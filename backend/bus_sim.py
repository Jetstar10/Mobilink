"""Demonstration bus simulation.

Buses move back and forth along road geometry (data/simulated_bus_routes.json) at a
simulated speed. The simulation clock only advances while the simulation is running
and is scaled by the speed multiplier. Seat, bay, ramp and crowd states are generated
deterministically from the simulated crowd level and can be overridden by admin
scenarios. Everything here is SIMULATED and must never be shown as live occupancy.
"""
import hashlib
import json
import math
import time

from config import DATA_DIR, SIMULATED, iso_now
from geo import cumulative_lengths, interpolate, project_onto_polyline

BUS_SPEED_M_PER_S = 6.5          # ~23 km/h average including traffic (simulated)
STOP_DWELL_S = 20
SEAT_EPOCH_S = 90                # seat states re-sampled every 90 simulated seconds
OCCUPANCY_DISCLAIMER = "Simulated occupancy for demonstration. This is not live seat or bay occupancy."
DEMAND_FACTOR = {"Low": 0.7, "Normal": 1.0, "High": 1.3}
PRIORITY_SEATS = [("P1", "Front left, facing aisle"), ("P2", "Front left, behind P1"),
                  ("P3", "Front right, facing aisle"), ("P4", "Front right, behind P3")]
REGULAR_ROWS = 5                 # 5 rows x 4 seats behind the priority area
BAYS = [("W1", "Wheelchair bay opposite middle door"), ("W2", "Wheelchair / pram bay beside W1")]


def _unit(*parts):
    digest = hashlib.sha256("|".join(str(part) for part in parts).encode()).hexdigest()
    return int(digest[:8], 16) / 0xFFFFFFFF


class BusSimulation:
    def __init__(self, routes_path=None, clock=time.monotonic):
        with open(routes_path or DATA_DIR / "simulated_bus_routes.json", encoding="utf-8") as handle:
            self.meta = json.load(handle)
        self.clock = clock
        self.routes = {}
        for route in self.meta["routes"]:
            geometry = route["geometry"]
            cumulative = cumulative_lengths(geometry)
            stops = []
            for stop in route["stops"]:
                along = project_onto_polyline([stop["lat"], stop["lng"]], geometry, cumulative)
                stops.append({**stop, "along": along})
            stops.sort(key=lambda stop: stop["along"])
            self.routes[route["service"]] = {**route, "cumulative": cumulative, "length": cumulative[-1], "stops": stops}
        self.reset()

    # ----------------------------------------------------------------- control
    def reset(self):
        self.sim_seconds = 0.0
        self.last_real = self.clock()
        self.running = True
        self.speed = 1
        self.demand = "Normal"
        self.overrides = {}
        self.history = []
        self.buses = []
        for service, route in self.routes.items():
            cycle = 2 * route["length"]
            for index, offset_share in enumerate((0.1, 0.6)):
                self.buses.append({
                    "id": f"{service}-{'AB'[index]}", "service": service, "routeName": route["name"],
                    "offset": cycle * offset_share, "baseCrowd": 35 + 25 * _unit(service, index),
                    "type": "Low-floor wheelchair-accessible (simulated)",
                    "sensorHealth": 97 if index == 0 else 88,
                })

    def advance(self):
        now = self.clock()
        if self.running:
            self.sim_seconds += (now - self.last_real) * self.speed
        self.last_real = now

    def set_running(self, running):
        self.advance()
        self.running = running

    def set_speed(self, speed):
        self.advance()
        self.speed = speed

    def set_demand(self, demand):
        self.demand = demand

    def bus_ids(self):
        return [bus["id"] for bus in self.buses]

    def override(self, bus_id, **changes):
        self.overrides.setdefault(bus_id, {}).update(changes)

    def clear_overrides(self, bus_id=None):
        if bus_id:
            self.overrides.pop(bus_id, None)
        else:
            self.overrides.clear()

    # ------------------------------------------------------------------- state
    def _position(self, bus):
        route = self.routes[bus["service"]]
        length = route["length"]
        # Each stop adds a dwell; approximate by slowing the effective speed.
        effective_speed = BUS_SPEED_M_PER_S * length / (length + BUS_SPEED_M_PER_S * STOP_DWELL_S * len(route["stops"]))
        travelled = (bus["offset"] + effective_speed * self.sim_seconds) % (2 * length)
        forward = travelled < length
        along = travelled if forward else 2 * length - travelled
        point, heading = interpolate(route["geometry"], route["cumulative"], along)
        if not forward:
            heading = (heading + 180) % 360
        return route, along, forward, point, heading, effective_speed

    def _crowd(self, bus):
        override = self.overrides.get(bus["id"], {}).get("crowding")
        if override is not None:
            return override
        wave = 12 * math.sin(self.sim_seconds / 600 + bus["offset"])
        value = (bus["baseCrowd"] + wave) * DEMAND_FACTOR.get(self.demand, 1.0)
        return int(max(5, min(98, round(value))))

    def _layout(self, bus, crowd):
        epoch = int(self.sim_seconds // SEAT_EPOCH_S)
        overrides = self.overrides.get(bus["id"], {})
        occupied_share = min(0.95, crowd / 100 * 1.05)

        def seat_state(seat_id, bias=0.0):
            if bus["sensorHealth"] < 90 and seat_id in {"P4", "R3C"}:
                return "UNKNOWN"
            return "OCCUPIED" if _unit(bus["id"], seat_id, epoch) < occupied_share + bias else "AVAILABLE"

        priority = []
        for seat_id, location in PRIORITY_SEATS:
            state = overrides.get("prioritySeats") or seat_state(seat_id, -0.1)
            priority.append({"id": seat_id, "kind": "priority", "location": location, "state": state})
        regular = []
        for row in range(1, REGULAR_ROWS + 1):
            for column in "ABCD":
                seat_id = f"R{row}{column}"
                regular.append({"id": seat_id, "kind": "regular", "row": row, "column": column,
                                "location": f"Row {row}, seat {column}", "state": seat_state(seat_id)})
        bays = [{"id": bay_id, "kind": "wheelchair-bay", "location": location,
                 "state": overrides.get("bays") or ("OCCUPIED" if _unit(bus["id"], bay_id, epoch) < occupied_share * 0.5 else "AVAILABLE")}
                for bay_id, location in BAYS]
        return {
            "prioritySeats": priority,
            "regularSeats": regular,
            "wheelchairBays": bays,
            "doors": [
                {"id": "front", "label": "Front door (boarding)", "position": "front", "state": "OPERATIONAL"},
                {"id": "middle", "label": "Middle door (alighting, ramp)", "position": "middle", "state": "OPERATIONAL"},
            ],
            "ramp": {"id": "ramp", "label": "Manual boarding ramp at middle door", "state": overrides.get("ramp") or "OPERATIONAL"},
            "dataStatus": SIMULATED,
            "disclaimer": OCCUPANCY_DISCLAIMER,
        }

    def snapshot(self):
        self.advance()
        output = []
        for bus in self.buses:
            route, along, forward, point, heading, speed = self._position(bus)
            ordered = route["stops"] if forward else list(reversed(route["stops"]))
            ahead = [stop for stop in ordered if (stop["along"] > along + 5 if forward else stop["along"] < along - 5)]
            upcoming = []
            for stop in ahead[:5]:
                gap = abs(stop["along"] - along)
                upcoming.append({"id": stop["id"], "name": stop["name"], "lat": stop["lat"], "lng": stop["lng"],
                                 "etaMinutes": max(1, round(gap / speed / 60))})
            crowd = self._crowd(bus)
            layout = self._layout(bus, crowd)
            passed = {stop["id"] for stop in ordered} - {stop["id"] for stop in ahead}
            output.append({
                "id": bus["id"], "service": bus["service"], "routeName": bus["routeName"], "type": bus["type"],
                "lat": round(point[0], 6), "lng": round(point[1], 6), "heading": round(heading),
                "direction": f"towards {ordered[-1]['name']}",
                "stops": [{"id": stop["id"], "name": stop["name"], "lat": stop["lat"], "lng": stop["lng"],
                           "passed": stop["id"] in passed} for stop in ordered],
                "upcomingStops": upcoming,
                "nextStop": upcoming[0]["name"] if upcoming else ordered[-1]["name"],
                "arrival": f"{upcoming[0]['etaMinutes']} min" if upcoming else "Arriving",
                "crowding": crowd,
                "crowdLevel": "Low" if crowd < 50 else "Moderate" if crowd < 80 else "High",
                "layout": layout,
                # Legacy summary fields used by older clients.
                "seats": [{"id": seat["id"], "location": seat["location"],
                           "state": "UNOCCUPIED" if seat["state"] == "AVAILABLE" else seat["state"]} for seat in layout["prioritySeats"]],
                "bay": layout["wheelchairBays"][0]["state"],
                "sensorHealth": bus["sensorHealth"],
                "running": self.running,
                "lastUpdated": iso_now(),
                "dataStatus": SIMULATED,
                "disclaimer": OCCUPANCY_DISCLAIMER,
            })
        self._sample_history(output)
        return output

    def _sample_history(self, buses):
        now = time.time()
        if self.history and now - self.history[-1]["epoch"] < 10:
            return
        seats = [seat for bus in buses for seat in bus["layout"]["prioritySeats"] if seat["state"] != "UNKNOWN"]
        bays = [bay for bus in buses for bay in bus["layout"]["wheelchairBays"]]
        self.history.append({
            "epoch": now, "at": iso_now(),
            "prioritySeatOccupancy": round(100 * sum(s["state"] == "OCCUPIED" for s in seats) / max(1, len(seats))),
            "wheelchairBayOccupancy": round(100 * sum(b["state"] == "OCCUPIED" for b in bays) / max(1, len(bays))),
            "averageCrowding": round(sum(bus["crowding"] for bus in buses) / max(1, len(buses))),
        })
        self.history = self.history[-30:]

    def stops(self):
        stops = {}
        for service, route in self.routes.items():
            for stop in route["stops"]:
                entry = stops.setdefault(stop["name"], {"id": f"stop-{stop['name'].casefold().replace(' ', '-')}", "name": stop["name"],
                                                        "lat": stop["lat"], "lng": stop["lng"], "services": [],
                                                        "dataStatus": SIMULATED, "source": "SIMULATED"})
                entry["services"].append(service)
        return list(stops.values())

    def route_shapes(self):
        return [{"service": service, "name": route["name"], "geometry": route["geometry"],
                 "stops": [{"id": s["id"], "name": s["name"], "lat": s["lat"], "lng": s["lng"]} for s in route["stops"]],
                 "dataStatus": SIMULATED} for service, route in self.routes.items()]
