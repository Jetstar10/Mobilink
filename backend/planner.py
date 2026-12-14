"""Journey planner: MRT network graph + OpenStreetMap foot routing.

Algorithm
1. Resolve origin/destination to coordinates (never invented).
2. Candidate stations: up to 4 nearest graph stations to each end (<= 2.5 km).
3. For each station pair, Dijkstra over (station, line) states for two objectives:
   fastest (transfer = 6 min) and fewest transfers (transfer = 1000).
   A walk-only candidate is added when the ends are within 1.5 km.
4. Up to three distinct options are selected (fastest, fewest changes, least walking)
   using straight-line estimates, then only those options are walked with the
   configured OSM foot router (real geometry, distance and turn steps).
5. Whole-journey constraints are applied to the routed walks: longest continuous walk,
   total walking, number of train changes. Excluded options are listed with reasons.
6. Ranking: score = minutes + transferWeight * changes + walkWeight * totalWalk / 80,
   transferWeight = 10 if "fewer transfers" is preferred else 5, walkWeight = 2 if any
   mobility need is set else 1. Lowest score is recommended.
Accessibility is never inferred: it is reported as UNKNOWN unless verified data exists.
"""
from config import ESTIMATED, STATIC, UNAVAILABLE, UNKNOWN, iso_now
from geo import haversine_m, point_to_polyline_m
from mrt_graph import FIRST_WAIT_MIN

WALK_SPEED_M_PER_MIN = 66          # ~1.1 m/s, used only for pre-selection estimates
DETOUR_FACTOR = 1.3                # straight line -> walking estimate
WALK_ONLY_MAX_STRAIGHT_M = 1500
REPORT_NEAR_ROUTE_M = 40
MOBILITY_NEEDS = ("wheelchair", "stepFree", "walkingAid", "balanceSensitive", "restOpportunities")
WALK_ACCESS_NOTE = ("OpenStreetMap foot routing does not verify wheelchair fit, kerbs, surface, slope, "
                    "temporary obstructions or rest stops.")
RANKING_METHOD = ("Score = estimated minutes + 5 per train change in the ranking (10 if you prefer fewer changes) "
                  "+ total walking metres / 80 (doubled when a mobility need is set). Lowest score is recommended.")


def _metres(value):
    return f"{int(round(value))} m"


class JourneyPlanner:
    def __init__(self, network):
        self.network = network

    # -------------------------------------------------------------- helpers
    @staticmethod
    def normalise_profile(profile):
        continuous = int(profile.get("maxContinuousWalk") or profile.get("walkingDistance") or 500)
        total = int(profile.get("maxTotalWalk") or max(1000, continuous))
        return {
            "maxContinuousWalk": continuous,
            "maxTotalWalk": max(total, 0),
            "transferTolerance": int(profile.get("transferTolerance", 2)),
            "fewerTransfers": bool(profile.get("fewerTransfers", True)),
            "maxCost": profile.get("maxCost"),
            "needs": [key for key in MOBILITY_NEEDS if profile.get(key)],
        }

    def _walk_leg(self, router, cache, start_label, start_point, end_label, end_point):
        leg = {
            "mode": "Walk", "service": "Walk", "from": start_label, "to": end_label,
            "fromCoordinate": start_point, "toCoordinate": end_point, "coordinates": [], "steps": [],
            "distance": 0, "duration": 0, "source": "OPENSTREETMAP_FOOT", "dataStatus": ESTIMATED,
            "instruction": "No walking required at this mapped point.",
            "accessibility": "Start and end are the same mapped point.",
        }
        if haversine_m(start_point, end_point) < 1:
            return leg
        key = (tuple(start_point), tuple(end_point))
        routed = cache.get(key)
        if routed is None:
            routed = router.route(start_point, end_point)
            cache[key] = routed
        leg.update(
            coordinates=routed["coordinates"], distance=routed["distance"], duration=routed["duration"],
            fromCoordinate=routed["startCoordinate"], toCoordinate=routed["endCoordinate"], steps=routed["steps"],
            source=routed["source"], instruction="Follow the pedestrian directions shown below.",
            accessibility=WALK_ACCESS_NOTE,
        )
        return leg

    def _candidates(self, origin_point, destination_point):
        candidates = []
        straight = haversine_m(origin_point, destination_point)
        if straight <= WALK_ONLY_MAX_STRAIGHT_M:
            candidates.append({"kind": "walk", "transfers": 0, "access": straight, "egress": 0.0,
                               "minutes": straight * DETOUR_FACTOR / WALK_SPEED_M_PER_MIN, "signature": ("walk",)})
        origin_stations = self.network.nearest_stations(origin_point, k=4, max_distance_m=2500)
        destination_stations = self.network.nearest_stations(destination_point, k=4, max_distance_m=2500)
        seen = set()
        for access, origin_station in origin_stations:
            for egress, destination_station in destination_stations:
                if origin_station == destination_station:
                    continue
                for objective in ("fastest", "fewest-transfers"):
                    path = self.network.shortest_path(origin_station, destination_station, objective)
                    if path is None:
                        continue
                    signature = (origin_station, destination_station, path.signature)
                    if signature in seen:
                        continue
                    seen.add(signature)
                    walk_minutes = (access + egress) * DETOUR_FACTOR / WALK_SPEED_M_PER_MIN
                    candidates.append({
                        "kind": "rail", "originStation": origin_station, "destinationStation": destination_station,
                        "path": path, "transfers": path.transfers, "access": access, "egress": egress,
                        "minutes": walk_minutes + path.minutes, "signature": signature,
                    })
        return candidates

    @staticmethod
    def _select(candidates, limits):
        def plausible(candidate, factor):
            # factor 1: straight line (a lower bound on the routed walk); DETOUR_FACTOR: typical routed estimate.
            return (max(candidate["access"], candidate["egress"]) * factor <= limits["maxContinuousWalk"]
                    and (candidate["access"] + candidate["egress"]) * factor <= limits["maxTotalWalk"]
                    and candidate["transfers"] <= limits["transferTolerance"])
        # Prefer options whose estimated real walk fits, so a long walk that will fail the check
        # does not crowd out a qualifying option (e.g. riding on with one change instead of walking 900 m).
        pool = ([candidate for candidate in candidates if plausible(candidate, DETOUR_FACTOR)]
                or [candidate for candidate in candidates if plausible(candidate, 1.0)] or candidates)
        if not pool:
            return []
        criteria = [
            ("fastest", "Fastest", lambda c: (c["minutes"], c["transfers"])),
            ("fewest-transfers", "Fewest changes", lambda c: (c["transfers"], c["minutes"])),
            ("least-walking", "Least walking", lambda c: (c["access"] + c["egress"], c["minutes"])),
        ]
        chosen = []
        for route_id, label, key in criteria:
            best = min(pool, key=key)
            existing = next((item for item in chosen if item["candidate"]["signature"] == best["signature"]), None)
            if existing:
                existing["labels"].append(label)
            else:
                chosen.append({"id": route_id, "labels": [label], "candidate": best})
        if len(chosen) < 2:
            others = sorted((c for c in pool if c["signature"] != chosen[0]["candidate"]["signature"]), key=lambda c: c["minutes"])
            if others:
                chosen.append({"id": "alternative", "labels": ["Alternative"], "candidate": others[0]})
        return chosen

    # ----------------------------------------------------------------- plan
    def plan(self, origin_text, destination_text, origin, destination, profile, router, verified_reports=(), provider=None):
        limits = self.normalise_profile(profile)
        origin_label, origin_point = origin
        destination_label, destination_point = destination
        base = {
            "origin": origin_text, "destination": destination_text, "generatedAt": iso_now(),
            "constraints": {key: limits[key] for key in ("maxContinuousWalk", "maxTotalWalk", "transferTolerance")},
            "rankingMethod": RANKING_METHOD, "provider": "MRT_NETWORK_GRAPH+OSM_FOOT", "excluded": [],
            "dataSources": {
                "rail": {"source": "MRT_NETWORK_GRAPH", "dataStatus": STATIC, "verifiedAsOf": self.network.meta.get("verifiedAsOf")},
                "walking": {"source": "OPENSTREETMAP_FOOT", "dataStatus": ESTIMATED},
                "timing": {"dataStatus": ESTIMATED},
                "fare": {"dataStatus": UNAVAILABLE},
                "accessibility": {"dataStatus": UNKNOWN},
                "buses": {"dataStatus": UNAVAILABLE, "note": "Bus routing needs a transit provider (OneMap)."},
            },
            "uncertainty": ("MRT lines and interchanges come from a static network graph; travel times are estimates. "
                            "Walking geometry is routed on the OpenStreetMap foot network. Wheelchair fit, steps, kerbs, "
                            "surface, slope, lifts, temporary obstructions and rest stops are not verified. Fares are unavailable."),
        }
        if not origin_point or not destination_point:
            missing = "starting point" if not origin_point else "destination"
            message = (f"MOBILINK could not find your {missing} on the map. Choose a suggestion from the list, "
                       f"or pick the {missing} on the map.")
            base.update(recommendedId="needs-location", recommendationReason="", alternatives=[{
                "id": "needs-location", "label": f"Choose a {missing} on the map", "duration": None, "walking": 0,
                "transfers": 0, "cost": None, "details": [message], "source": UNAVAILABLE, "legs": [],
                "mapAvailable": False, "mapMessage": message, "walkingSource": "Unavailable",
                "accessibilityStatus": UNKNOWN, "fareType": "Fare unavailable", "fareStatus": UNAVAILABLE,
                "reliability": "No route can be calculated without a mapped location.", "qualification": [], "warnings": [],
            }])
            return base

        built = []
        if provider is not None:
            itineraries = provider.plan(origin_point, destination_point, max_walk_distance=limits["maxContinuousWalk"], num_itineraries=3)
            base["provider"] = provider.name
            base["dataSources"].update({
                "rail": {"source": provider.name, "dataStatus": ESTIMATED},
                "walking": {"source": provider.name, "dataStatus": ESTIMATED},
                "fare": {"source": provider.name, "dataStatus": ESTIMATED},
                "buses": {"source": provider.name, "dataStatus": ESTIMATED},
            })
            for index, itinerary in enumerate(itineraries):
                legs = itinerary["legs"]
                walk_minutes = sum(leg["duration"] for leg in legs if leg["mode"] == "Walk")
                option = {"id": f"option-{index + 1}", "labels": [f"Option {index + 1}"]}
                built.append(self._evaluate(option, legs, [leg for leg in legs if leg["mode"] != "Walk"],
                                            max(0, itinerary["duration"] - walk_minutes), limits, verified_reports,
                                            fare=itinerary["fare"], source=provider.name))
            chosen = []
        else:
            chosen = self._select(self._candidates(origin_point, destination_point), limits)
        cache = {}
        for option in chosen:
            candidate = option["candidate"]
            if candidate["kind"] == "walk":
                legs = [self._walk_leg(router, cache, origin_label, origin_point, destination_label, destination_point)]
                rail_legs, rail_minutes = [], 0
            else:
                network = self.network
                origin_station = network.stations[candidate["originStation"]]
                destination_station = network.stations[candidate["destinationStation"]]
                rail_legs = network.legs_for_path(candidate["path"])
                rail_minutes = sum(leg["duration"] for leg in rail_legs) + FIRST_WAIT_MIN
                legs = [
                    self._walk_leg(router, cache, origin_label, origin_point, f"{origin_station.name} MRT", origin_station.point),
                    *rail_legs,
                    self._walk_leg(router, cache, f"{destination_station.name} MRT", destination_station.point, destination_label, destination_point),
                ]
                # A trip that starts or ends at the station itself has no access/egress walk to show.
                legs = [leg for leg in legs if leg["mode"] != "Walk" or leg["coordinates"]]
            built.append(self._evaluate(option, legs, rail_legs, rail_minutes, limits, verified_reports))

        qualifying = [route for route in built if route["qualifies"]]
        base["excluded"] = [{"id": route["id"], "label": route["label"], "reasons": route["failReasons"],
                             "walking": route["walking"], "longestWalk": route["longestWalk"]}
                            for route in built if not route["qualifies"]]
        for route in built:
            route.pop("qualifies")
        if not qualifying:
            base["alternatives"] = [self._no_match(built, limits)]
            base["recommendedId"] = "no-match"
            base["recommendationReason"] = ""
            return base
        weight_transfer = 10 if limits["fewerTransfers"] else 5
        weight_walk = 2 if limits["needs"] else 1
        for route in qualifying:
            route["rankScore"] = round(route["duration"] + weight_transfer * route["transfers"] + weight_walk * route["walking"] / 80, 1)
            route.pop("failReasons")
        qualifying.sort(key=lambda route: route["rankScore"])
        recommended = qualifying[0]
        reason = "Lowest combined score of estimated time, train changes and walking."
        if limits["needs"]:
            reason += " Accessibility along the route is not verified."
        recommended["recommendationReason"] = reason
        base.update(alternatives=qualifying, recommendedId=recommended["id"], recommendationReason=reason)
        return base

    def _evaluate(self, option, legs, rail_legs, rail_minutes, limits, verified_reports, fare=None, source=None):
        walks = [leg for leg in legs if leg["mode"] == "Walk"]
        longest = max((leg["distance"] for leg in walks), default=0)
        total = sum(leg["distance"] for leg in walks)
        transfers = sum(leg["mode"] == "Transfer" for leg in legs)
        duration = max(1, round(sum(leg["duration"] for leg in walks) + rail_minutes))
        passes, fails = [], []
        if longest <= limits["maxContinuousWalk"]:
            passes.append(f"Longest single walk {_metres(longest)} is within your {_metres(limits['maxContinuousWalk'])} limit.")
        else:
            fails.append(f"Needs a {_metres(longest)} continuous walk, above your {_metres(limits['maxContinuousWalk'])} walking-distance limit.")
        if total <= limits["maxTotalWalk"]:
            passes.append(f"Total walking {_metres(total)} is within your {_metres(limits['maxTotalWalk'])} limit for the whole trip.")
        else:
            fails.append(f"Total walking {_metres(total)} is above your {_metres(limits['maxTotalWalk'])} limit for the whole trip.")
        if transfers <= limits["transferTolerance"]:
            passes.append(f"{transfers} train change{'s' if transfers != 1 else ''} (you allow up to {limits['transferTolerance']}).")
        else:
            fails.append(f"Needs {transfers} train changes; you allow up to {limits['transferTolerance']}.")
        if transfers:
            passes.append("Walking inside interchange stations is not measured and is not included in these totals.")

        details = []
        if rail_legs:
            details.append(f"Includes about {round(FIRST_WAIT_MIN)} min estimated platform wait; train times are estimates.")
        if fare is not None and limits["maxCost"] is not None and fare > float(limits["maxCost"]):
            fails.append(f"Estimated fare ${fare:.2f} is above your ${float(limits['maxCost']):.2f} limit.")
        elif fare is None and limits["maxCost"] is not None:
            details.append(f"Your maximum fare (${float(limits['maxCost']):.2f}) could not be checked: fare data is unavailable without a fare provider.")
        details.append("Step-free access, lifts and rest places along this route are unknown (not verified). Unknown does not mean inaccessible, but MOBILINK cannot confirm it.")
        if limits["needs"]:
            details.append("Suitability for your access needs is not verified by this route data.")

        warnings, unmapped = [], 0
        stations_on_route = {leg["from"] for leg in rail_legs} | {leg["to"] for leg in rail_legs}
        for report in verified_reports:
            lat, lng = report.get("lat"), report.get("lng")
            if lat is not None and lng is not None:
                for walk in walks:
                    if walk["coordinates"] and point_to_polyline_m([lat, lng], walk["coordinates"]) <= REPORT_NEAR_ROUTE_M:
                        warnings.append(f"Verified report near your walk ({walk['from']} → {walk['to']}): {report['category']} at "
                                        f"{report['location']}. MOBILINK cannot reroute around it; check before travelling.")
                        break
                continue
            location = str(report.get("location", "")).casefold()
            station = next((name for name in stations_on_route if name.casefold() in location), None)
            if station:
                warnings.append(f"Verified report at {station}: {report['category']} — {report['description']}")
            else:
                unmapped += 1
        if unmapped:
            details.append(f"{unmapped} verified report(s) have no map position and could not be checked against this route.")

        modes = [leg["mode"] for leg in legs if not (leg["mode"] == "Walk" and leg["distance"] == 0)]
        return {
            "id": option["id"], "label": " · ".join(option["labels"]),
            "duration": duration, "durationStatus": ESTIMATED,
            "walking": total, "longestWalk": longest, "transfers": transfers,
            "cost": fare, "fareStatus": ESTIMATED if fare is not None else UNAVAILABLE,
            "fareType": f"Estimated fare from {source}" if fare is not None else "Fare unavailable (needs a fare provider)",
            "accessibilityStatus": UNKNOWN, "source": ESTIMATED, "legs": legs, "modes": list(dict.fromkeys(modes)),
            "mapAvailable": True, "mapMessage": "", "walkingSource": "OpenStreetMap foot routing",
            "reliability": (f"Itinerary from {source} (timetable-based, not live)." if source else
                            "MRT connections from the static network graph; times estimated; walking routed on OpenStreetMap."),
            "details": details, "qualification": passes, "failReasons": fails, "warnings": warnings,
            "qualifies": not fails,
        }

    @staticmethod
    def _no_match(built, limits):
        walk_blocked = [route for route in built if any("walk" in reason.lower() for reason in route["failReasons"])]
        transfer_blocked = [route for route in built if any("train changes" in reason for reason in route["failReasons"])]
        fare_blocked = [route for route in built if any("fare" in reason for reason in route["failReasons"])]
        if walk_blocked:
            shortest = min(walk_blocked, key=lambda route: (route["longestWalk"], route["walking"]))
            label = "No route within your walking limit"
            message = (f"The shortest mapped option needs a {_metres(shortest['longestWalk'])} continuous walk "
                       f"({_metres(shortest['walking'])} in total), above your {_metres(limits['maxContinuousWalk'])} "
                       f"walking-distance limit or {_metres(limits['maxTotalWalk'])} total limit.")
            details = [message, "Increase your comfortable walking distance in My needs, or choose a destination closer to a station."]
        elif transfer_blocked:
            label = "No route within your train-change limit"
            message = f"Every option needs more than {limits['transferTolerance']} train change(s)."
            details = [message, "Allow more train changes in My needs to see these options."]
        elif fare_blocked:
            label = "No route within your fare limit"
            message = "Every option's estimated fare is above your maximum trip cost."
            details = [message, "Increase your maximum trip cost in My needs."]
        else:
            label = "No route found"
            message = "MOBILINK could not find a rail connection between these places."
            details = [message]
        return {
            "id": "no-match", "label": label, "duration": None, "walking": 0, "transfers": 0, "cost": None,
            "details": details, "source": ESTIMATED, "legs": [], "mapAvailable": False, "mapMessage": message,
            "walkingSource": "Unavailable", "accessibilityStatus": UNKNOWN, "fareType": "Fare unavailable",
            "fareStatus": UNAVAILABLE, "reliability": "No qualifying mapped route", "qualification": [], "warnings": [],
            "rejected": [{"label": route["label"], "reasons": route["failReasons"]} for route in built],
        }
