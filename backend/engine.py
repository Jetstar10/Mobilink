"""MOBILINK application core.

Owns place resolution, the demonstration simulation (buses, station lifts, alerts),
the durable report store and the journey planner. Simulated state is always labelled
SIMULATED; static reference data STATIC; passenger reports REPORTED.
"""
import json
import os
from pathlib import Path

from bus_sim import BusSimulation
from config import ESTIMATED, REPORTED, SIMULATED, STATIC, UNKNOWN, iso_now, is_production, runtime_data_dir, simulation_enabled
from mrt_graph import MRTNetwork
from planner import JourneyPlanner
from providers import ProviderError, ProviderNotConfigured
from providers.onemap import OneMapTransitProvider
from report_store import ReportStore
from routing import OSMFootRouter

with Path(__file__).with_name("singapore_locations.json").open(encoding="utf-8") as locations_file:
    LOCATION_CATALOG = json.load(locations_file)

STATION_POINTS = {
    f"{station['name']} {station['mode']}": [station["lat"], station["lng"]]
    for station in LOCATION_CATALOG["stations"]
}
PLACE_LOOKUP = {
    alias.casefold(): (place["name"], [place["lat"], place["lng"]])
    for place in LOCATION_CATALOG["places"]
    for alias in [place["name"], *place["aliases"]]
}
STATION_LOOKUP = {}
for station in LOCATION_CATALOG["stations"]:
    station_name = station["name"]
    station_mode = station["mode"]
    point = [station["lat"], station["lng"]]
    for alias in (
        station_name,
        f"{station_name} {station_mode}",
        f"{station_name} {station_mode} station",
        f"{station_name} station",
    ):
        STATION_LOOKUP[alias.casefold()] = (station_name, point)

DEFAULT_BUS_TARGET = "D1-A"
BUS_SCENARIOS = {"BUS_CROWDED", "SEATS_OCCUPIED", "SEATS_AVAILABLE", "BAY_OCCUPIED", "BAY_AVAILABLE", "RAMP_FAULT", "CLEAR_BUS"}


class MobilitySimulation:
    def __init__(self, walking_router=None, report_store=None, bus_simulation=None, network=None, transit_provider=None):
        self.walking_router = walking_router or OSMFootRouter()
        self.report_store = report_store or ReportStore(path=None, seed_demo=True)
        self.bus_sim = bus_simulation or BusSimulation()
        self.network = network or MRTNetwork(location_catalog=LOCATION_CATALOG)
        self.planner = JourneyPlanner(self.network)
        self.transit_provider_name = os.getenv("TRANSIT_PROVIDER", "graph").strip().lower()
        self.transit_provider = transit_provider or (OneMapTransitProvider() if self.transit_provider_name == "onemap" else None)
        self.reset()

    # ------------------------------------------------------------- simulation
    def reset(self):
        self.bus_sim.reset()
        self.events = []
        self.mrt_data = [
            {"line": "East-West Line", "lineCode": "EW", "colour": "#009645", "station": "Jurong East", "arrival": "2 min",
             "lift": "Operational", "crowding": "Moderate", "dataStatus": SIMULATED},
            {"line": "North East Line", "lineCode": "NE", "colour": "#9900AA", "station": "HarbourFront", "arrival": "5 min",
             "lift": "Operational", "crowding": "Low", "dataStatus": SIMULATED},
        ]
        self.alerts = []

    @property
    def running(self):
        return self.bus_sim.running

    @property
    def speed(self):
        return self.bus_sim.speed

    @property
    def demand(self):
        return self.bus_sim.demand

    def status(self):
        return {"running": self.running, "speed": self.speed, "demand": self.demand, "activeScenario": self._active_scenario(),
                "simulationEnabled": simulation_enabled(), "dataStatus": SIMULATED}

    def _active_scenario(self):
        return self.events[0]["message"] if self.events else "Normal operations"

    def control(self, action):
        action = action.lower()
        if action == "start":
            self.bus_sim.set_running(True)
        if action == "pause":
            self.bus_sim.set_running(False)
        if action == "reset":
            self.reset()
        if action in {"1", "2", "4", "10"}:
            self.bus_sim.set_speed(int(action))
        if action in {"low", "normal", "high"}:
            self.bus_sim.set_demand(action.title())
        return self.status()

    def trigger(self, kind, bus_id=None, actor="admin"):
        target = bus_id or DEFAULT_BUS_TARGET
        if kind in BUS_SCENARIOS and target not in self.bus_sim.bus_ids():
            return {"ok": False, "message": f"Bus {target} not found", "status": self.status()}
        label = f"Bus {target}"
        if kind == "RESET":
            self.reset()
            return {"ok": True, "message": "Simulation reset", "status": self.status()}
        if kind == "BUS_CROWDED":
            self.bus_sim.override(target, crowding=94)
            message = f"{label} crowding set to high (94%)"
        elif kind == "SEATS_OCCUPIED":
            self.bus_sim.override(target, prioritySeats="OCCUPIED")
            message = f"{label} priority seats occupied"
        elif kind == "SEATS_AVAILABLE":
            self.bus_sim.override(target, prioritySeats="AVAILABLE")
            message = f"{label} priority seats available"
        elif kind == "BAY_OCCUPIED":
            self.bus_sim.override(target, bays="OCCUPIED")
            message = f"{label} wheelchair bays occupied"
        elif kind == "BAY_AVAILABLE":
            self.bus_sim.override(target, bays="AVAILABLE")
            message = f"{label} wheelchair bays available"
        elif kind == "RAMP_FAULT":
            self.bus_sim.override(target, ramp="FAULT")
            message = f"{label} boarding ramp fault"
        elif kind == "CLEAR_BUS":
            self.bus_sim.clear_overrides(target)
            message = f"{label} returned to normal simulated behaviour"
        elif kind == "LIFT_BREAKDOWN":
            self.mrt_data[0]["lift"] = "Out of service"
            message = "Jurong East lift broke down"
        elif kind == "TRAIN_DISRUPTION":
            self.mrt_data[1]["crowding"] = "High"
            message = "North-East Line disruption simulated"
        elif kind == "PEDESTRIAN_OBSTRUCTION":
            self.alerts.insert(0, {"id": f"A-{len(self.events) + 1}", "severity": "advisory", "title": "Footpath obstruction",
                                   "message": "Simulated obstruction near Clementi Avenue 3 crossing.", "dataStatus": SIMULATED})
            message = "Pedestrian crossing obstruction simulated"
        elif kind == "DEMAND_INCREASE":
            self.bus_sim.set_demand("High")
            message = "Passenger demand increased"
        else:
            return {"ok": False, "message": "Unknown scenario", "status": self.status()}
        self.events.insert(0, {"type": kind, "busId": target if kind in BUS_SCENARIOS else None, "message": message,
                               "actor": actor, "at": iso_now(), "dataStatus": SIMULATED})
        self.events = self.events[:50]
        return {"ok": True, "message": message, "busId": target if kind in BUS_SCENARIOS else None, "status": self.status()}

    def stops(self):
        return self.bus_sim.stops()

    def buses(self):
        return self.bus_sim.snapshot()

    def bus_routes(self):
        return self.bus_sim.route_shapes()

    def mrt(self):
        return self.mrt_data

    def map_locations(self):
        jurong_lift = self.mrt_data[0]["lift"]
        return [
            {"id": "M1", "name": "Jurong East MRT lift", "type": "Lift", "lat": 1.3331, "lng": 103.7423,
             "status": "Lift unavailable" if jurong_lift != "Operational" else "Operational", "source": "SIMULATED"},
            {"id": "M4", "name": "Clementi Avenue 3 crossing", "type": "Hazard", "lat": 1.3128, "lng": 103.7641,
             "status": "Under review", "source": "SIMULATED"},
        ]

    def map_stations(self):
        return [
            {
                "id": f"rail-{station['mode'].lower()}-{station['name'].casefold().replace(' ', '-')}",
                "name": f"{station['name']} {station['mode']}",
                "type": station["mode"],
                "lat": station["lat"],
                "lng": station["lng"],
                "codes": self.network.station_label(station["name"]) if station["mode"] == "MRT" and station["name"] in self.network.stations else "",
                "status": "Location only · no live service status",
                "source": "OPENSTREETMAP",
            }
            for station in LOCATION_CATALOG["stations"]
        ]

    # --------------------------------------------------------------- planning
    def _resolve_journey_point(self, value):
        text = str(value).strip()
        coordinate_text = text
        coordinate_label = "Selected map point"
        opening_parenthesis = text.rfind("(")
        if opening_parenthesis > 0 and text.endswith(")"):
            coordinate_text = text[opening_parenthesis + 1:-1].strip()
            coordinate_label = text[:opening_parenthesis].strip() or coordinate_label
        parts = coordinate_text.split(",")
        if len(parts) == 2:
            try:
                lat, lng = float(parts[0]), float(parts[1])
                if 1.15 <= lat <= 1.48 and 103.6 <= lng <= 104.1:
                    return coordinate_label, [lat, lng]
            except ValueError:
                pass
        normalized = " ".join(text.casefold().split())
        place = PLACE_LOOKUP.get(normalized)
        if place:
            return place
        station = STATION_LOOKUP.get(normalized)
        if station:
            return station
        # Names in the verified MRT network (e.g. "Bukit Panjang MRT", listed in the catalogue only as an LRT stop).
        bare = normalized
        for suffix in (" mrt station", " mrt interchange", " mrt", " station", " interchange"):
            if bare.endswith(suffix):
                bare = bare[: -len(suffix)].strip()
                break
        for name, network_station in self.network.stations.items():
            if name.casefold() == bare and network_station.point:
                return name, network_station.point
        return None, None

    def plan(self, req):
        origin = self._resolve_journey_point(req["origin"])
        destination = self._resolve_journey_point(req["destination"])
        provider, notice = None, None
        if self.transit_provider_name == "onemap":
            if self.transit_provider is not None and self.transit_provider.configured:
                provider = self.transit_provider
            elif is_production():
                raise ProviderNotConfigured("TRANSIT_PROVIDER=onemap but OneMap credentials are not configured.")
            else:
                notice = "OneMap routing is selected but not configured, so these routes use MOBILINK's static MRT network graph."
        args = (req["origin"], req["destination"], origin, destination, req.get("profile") or {}, self.walking_router,
                self.report_store.verified())
        try:
            result = self.planner.plan(*args, provider=provider)
        except ProviderError as error:
            if provider is None or is_production():
                raise
            result = self.planner.plan(*args, provider=None)
            notice = f"OneMap routing failed ({error}). These routes use MOBILINK's static MRT network graph instead."
        if notice:
            result["providerNotice"] = notice
        return result

    def mrt_lines(self):
        return {"lines": self.network.public_lines(), "dataStatus": STATIC, **self.network.meta}

    # ------------------------------------------------------------ seat status
    def seat_status(self):
        return {"buses": self.buses(), "source": "SIMULATED", "dataStatus": SIMULATED, "timestamp": iso_now()}

    def predict(self, bus_id):
        bus = next((b for b in self.buses() if b["id"] == bus_id), None)
        if not bus:
            return {"busId": bus_id, "probability": None, "confidence": UNKNOWN, "note": "Bus not found", "dataStatus": UNKNOWN}
        seats = bus["layout"]["prioritySeats"]
        available = sum(s["state"] == "AVAILABLE" for s in seats)
        unknown = sum(s["state"] == "UNKNOWN" for s in seats)
        probability = round((available + 0.25 * unknown) / max(len(seats), 1), 2)
        return {"busId": bus_id, "probability": probability, "confidence": "Medium" if unknown else "High", "timestamp": iso_now(),
                "limitations": ["Transparent heuristic estimate", "Based on simulated seat states", "Not a measured real-time forecast"],
                "source": "ESTIMATED", "dataStatus": ESTIMATED}

    # ---------------------------------------------------------------- reports
    def reports(self, status=None):
        return self.report_store.list(status)

    def add_report(self, req):
        return self.report_store.add(req["category"], req["description"], req["location"], req.get("lat"), req.get("lng"), req.get("photoName"))

    def update_report(self, report_id, status, actor="admin", note=""):
        return self.report_store.transition(report_id, status, actor=actor, note=note)

    def confirm_report(self, report_id):
        return self.report_store.confirm(report_id)

    # -------------------------------------------------------------- analytics
    def analytics(self):
        buses = self.buses()
        reports = self.report_store.list()
        counts = {status: sum(r["status"] == status for r in reports) for status in ("SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED", "RESOLVED")}
        current = self.bus_sim.history[-1] if self.bus_sim.history else None
        lift_outages = [item["station"] for item in self.mrt_data if item["lift"] != "Operational"]
        recommendations = []
        if counts["SUBMITTED"] or counts["UNDER_REVIEW"]:
            recommendations.append({"title": "Review pending passenger reports",
                                    "detail": f"{counts['SUBMITTED'] + counts['UNDER_REVIEW']} report(s) await moderation; only verified reports affect journey guidance.",
                                    "source": REPORTED})
        for station in lift_outages:
            recommendations.append({"title": f"Lift outage at {station}", "detail": "Simulated lift outage; arrange alternative step-free guidance.", "source": SIMULATED})
        crowded = [bus["id"] for bus in buses if bus["crowdLevel"] == "High"]
        if crowded:
            recommendations.append({"title": "High crowding on simulated buses", "detail": ", ".join(crowded), "source": SIMULATED})
        return {
            "asOf": iso_now(),
            "prioritySeatOccupancy": current["prioritySeatOccupancy"] if current else None,
            "wheelchairBayOccupancy": current["wheelchairBayOccupancy"] if current else None,
            "averageCrowding": current["averageCrowding"] if current else None,
            "history": [{key: item[key] for key in ("at", "prioritySeatOccupancy", "wheelchairBayOccupancy", "averageCrowding")} for item in self.bus_sim.history],
            "liftOutages": len(lift_outages),
            "liftOutageStations": lift_outages,
            "reportCounts": counts,
            "verifiedReports": counts["VERIFIED"],
            "pendingReports": counts["SUBMITTED"] + counts["UNDER_REVIEW"],
            "fleet": [{"id": bus["id"], "service": bus["service"], "crowding": bus["crowding"], "crowdLevel": bus["crowdLevel"],
                       "nextStop": bus["nextStop"], "direction": bus["direction"]} for bus in buses],
            "events": self.events[:10],
            "sources": {"occupancy": SIMULATED, "lifts": SIMULATED, "reports": REPORTED, "planningScenario": SIMULATED},
            "underservedAreas": {
                "dataStatus": SIMULATED,
                "note": "Illustrative planning scenario with assumed values; not measured coverage.",
                "areas": [{"name": "Tengah North", "before": 38, "after": 71}, {"name": "Punggol East", "before": 47, "after": 74},
                          {"name": "Bukit Batok West", "before": 54, "after": 78}],
            },
            "recommendations": recommendations,
        }


def _default_store():
    return ReportStore(path=runtime_data_dir() / "reports.json", seed_demo=simulation_enabled())


simulation = MobilitySimulation(report_store=_default_store())
