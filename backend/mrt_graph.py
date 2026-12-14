"""Singapore MRT network graph and interchange-aware shortest paths.

The graph is built from backend/data/mrt_network.json (ordered station codes per
line). Stations are joined across lines by name, so a transfer is only possible
where the same station appears on two lines. Travel times are ESTIMATED
heuristics; the graph contains no live service, platform or lift information.
"""
from dataclasses import dataclass, field
import heapq
import json
import os

from config import DATA_DIR, ESTIMATED, STATIC
from geo import haversine_m

RIDE_MIN_PER_STOP = 2.2       # average station-to-station running + dwell time (estimate)
TRANSFER_MIN = 6.0            # interchange walk + wait allowance (estimate)
FIRST_WAIT_MIN = 4.0          # average initial platform wait (estimate)
FEWEST_TRANSFER_WEIGHT = 1000.0

STATION_SCHEMATIC_NOTE = "Drawn as straight lines between station locations, not the actual track alignment."
INTERCHANGE_WALK_NOTE = "Interchange walking time and distance are not available in MOBILINK's data. Allow extra time."
INTERCHANGE_ACCESS_NOTE = "Lift and step-free connection at this interchange is not verified. Ask station staff if you need a lift."


@dataclass
class Line:
    id: str
    code: str
    name: str
    short_name: str
    colour: str
    stations: list
    note: str = ""

    def public(self):
        return {"id": self.id, "code": self.code, "name": self.name, "shortName": self.short_name, "colour": self.colour}


@dataclass
class Station:
    name: str
    lat: float | None
    lng: float | None
    codes: dict = field(default_factory=dict)  # line id -> station code

    @property
    def point(self):
        return [self.lat, self.lng] if self.lat is not None and self.lng is not None else None


@dataclass
class RailPath:
    states: list          # [(station_name, line_id), ...]
    ride_stops: int
    transfers: int

    @property
    def minutes(self):
        return self.ride_stops * RIDE_MIN_PER_STOP + self.transfers * TRANSFER_MIN + FIRST_WAIT_MIN

    @property
    def signature(self):
        runs = []
        for name, line_id in self.states:
            if not runs or runs[-1][0] != line_id:
                runs.append([line_id, name, name])
            else:
                runs[-1][2] = name
        return tuple(tuple(run) for run in runs)


class MRTNetwork:
    def __init__(self, network_path=None, location_catalog=None, osm_refs_path=None, disabled_lines=None):
        network_path = network_path or DATA_DIR / "mrt_network.json"
        osm_refs_path = osm_refs_path or DATA_DIR / "osm_station_refs.json"
        with open(network_path, encoding="utf-8") as handle:
            raw = json.load(handle)
        self.meta = {key: raw.get(key) for key in ("source", "verifiedAsOf", "notes")}
        if disabled_lines is None:
            disabled_lines = {item.strip() for item in os.getenv("MRT_DISABLED_LINES", "").split(",") if item.strip()}
        if os.getenv("MRT_INCLUDE_UNVERIFIED_SEGMENTS", "").lower() in {"1", "true", "yes"}:
            include_unverified = True
        else:
            include_unverified = False

        coordinates = {}
        try:
            with open(osm_refs_path, encoding="utf-8") as handle:
                for item in json.load(handle).get("stations", []):
                    if item.get("lat") is not None:
                        coordinates[item["name"].casefold()] = (item["lat"], item["lng"])
        except FileNotFoundError:
            pass
        # Prefer the curated location catalog (MRT entries first, then any mode).
        if location_catalog:
            for station in sorted(location_catalog.get("stations", []), key=lambda s: s.get("mode") == "MRT"):
                coordinates[station["name"].casefold()] = (station["lat"], station["lng"])

        self.lines: dict[str, Line] = {}
        self.stations: dict[str, Station] = {}
        self.adjacency: dict[tuple, list] = {}
        for line_raw in raw["lines"]:
            if line_raw["id"] in disabled_lines:
                continue
            if not line_raw.get("inService", True) and not include_unverified:
                continue
            stations = [(code, name) for code, name in line_raw["stations"]]
            line = Line(
                id=line_raw["id"], code=line_raw["code"], name=line_raw["name"],
                short_name=line_raw.get("shortName", line_raw["name"]), colour=line_raw["colour"],
                stations=stations, note=line_raw.get("serviceNote", ""),
            )
            self.lines[line.id] = line
            for code, name in stations:
                station = self.stations.get(name)
                if station is None:
                    point = coordinates.get(name.casefold())
                    station = Station(name=name, lat=point[0] if point else None, lng=point[1] if point else None)
                    self.stations[name] = station
                station.codes[line.id] = code
            for (_, left), (_, right) in zip(stations, stations[1:]):
                self.adjacency.setdefault((left, line.id), []).append((right, line.id))
                self.adjacency.setdefault((right, line.id), []).append((left, line.id))

    # ----------------------------------------------------------------- queries
    def lines_at(self, station_name):
        station = self.stations.get(station_name)
        return list(station.codes) if station else []

    def is_interchange(self, station_name):
        return len(self.lines_at(station_name)) > 1

    def station_label(self, station_name):
        station = self.stations[station_name]
        return " / ".join(sorted(set(station.codes.values()), key=lambda code: code))

    def nearest_stations(self, point, k=4, max_distance_m=3000):
        ranked = sorted(
            ((haversine_m(point, station.point), station.name) for station in self.stations.values() if station.point),
        )
        within = [(distance, name) for distance, name in ranked if distance <= max_distance_m]
        return (within or ranked[:1])[:k]

    def shortest_path(self, origin, destination, objective="fastest"):
        """Dijkstra over (station, line) states. objective: 'fastest' | 'fewest-transfers'."""
        if origin not in self.stations or destination not in self.stations:
            return None
        transfer_weight = TRANSFER_MIN if objective == "fastest" else FEWEST_TRANSFER_WEIGHT
        start_states = [(origin, line_id) for line_id in self.lines_at(origin)]
        queue = [(0.0, 0, 0, state, None) for state in start_states]
        heapq.heapify(queue)
        best = {}
        previous = {}
        counter = 0
        while queue:
            cost, stops, transfers, state, parent = heapq.heappop(queue)
            if state in best:
                continue
            best[state] = (cost, stops, transfers)
            previous[state] = parent
            name, line_id = state
            if name == destination:
                states = []
                cursor = state
                while cursor is not None:
                    states.append(cursor)
                    cursor = previous[cursor]
                states.reverse()
                return RailPath(states=states, ride_stops=stops, transfers=transfers)
            for neighbour in self.adjacency.get(state, []):
                if neighbour not in best:
                    counter += 1
                    heapq.heappush(queue, (cost + RIDE_MIN_PER_STOP, stops + 1, transfers, neighbour, state))
            # A transfer is only possible to another line serving the same station.
            for other_line in self.lines_at(name):
                if other_line != line_id and (name, other_line) not in best and parent is not None and parent[1] == line_id:
                    heapq.heappush(queue, (cost + transfer_weight, stops, transfers + 1, (name, other_line), state))
        return None

    # ------------------------------------------------------------ leg builder
    def _direction(self, line, board, alight):
        names = [name for _, name in line.stations]
        board_index, alight_index = names.index(board), names.index(alight)
        terminal = names[-1] if alight_index > board_index else names[0]
        step = 1 if alight_index > board_index else -1
        next_station = names[board_index + step]
        ordered = [names[index] for index in range(board_index, alight_index + step, step)]
        return terminal, next_station, ordered

    def legs_for_path(self, path: RailPath):
        runs = []
        for name, line_id in path.states:
            if runs and runs[-1]["line"] == line_id:
                runs[-1]["stations"].append(name)
            else:
                runs.append({"line": line_id, "stations": [name]})
        runs = [run for run in runs if len(run["stations"]) > 1]
        legs = []
        for index, run in enumerate(runs):
            line = self.lines[run["line"]]
            board, alight = run["stations"][0], run["stations"][-1]
            terminal, next_station, ordered = self._direction(line, board, alight)
            stops = len(ordered) - 1
            if index > 0:
                previous_line = self.lines[runs[index - 1]["line"]]
                legs.append({
                    "mode": "Transfer",
                    "service": "Change trains",
                    "from": board,
                    "to": board,
                    "instruction": f"Change trains at {board}",
                    "station": {"name": board, "codes": self.station_label(board)},
                    "fromLine": {**previous_line.public(), "stationCode": self.stations[board].codes[previous_line.id]},
                    "toLine": {**line.public(), "stationCode": self.stations[board].codes[line.id]},
                    "nextDirection": f"towards {terminal}",
                    "nextStation": next_station,
                    "duration": round(TRANSFER_MIN),
                    "durationStatus": ESTIMATED,
                    "distance": 0,
                    "walkingTime": None,
                    "walkingTimeStatus": "UNKNOWN",
                    "walkingNote": INTERCHANGE_WALK_NOTE,
                    "stepFree": "UNKNOWN",
                    "accessibility": INTERCHANGE_ACCESS_NOTE,
                    "serviceNote": line.note,
                    "coordinates": [],
                    "fromCoordinate": self.stations[board].point,
                    "toCoordinate": self.stations[board].point,
                    "steps": [],
                    "source": "MRT_NETWORK_GRAPH",
                    "dataStatus": STATIC,
                })
            points = [self.stations[name].point for name in ordered if self.stations[name].point]
            legs.append({
                "mode": "MRT",
                "service": f"{line.code} · {line.short_name}",
                "from": board,
                "to": alight,
                "line": line.public(),
                "board": {"name": board, "code": self.stations[board].codes[line.id]},
                "alight": {"name": alight, "code": self.stations[alight].codes[line.id]},
                "direction": f"towards {terminal}",
                "nextStation": next_station,
                "intermediateStations": [
                    {"name": name, "code": self.stations[name].codes[line.id], "interchange": self.is_interchange(name)}
                    for name in ordered[1:-1]
                ],
                "stops": stops,
                "duration": max(1, round(stops * RIDE_MIN_PER_STOP)),
                "durationStatus": ESTIMATED,
                "distance": 0,
                "instruction": f"Board the {line.name} at {board} ({self.stations[board].codes[line.id]}) towards {terminal}. "
                               f"Ride {stops} stop{'s' if stops != 1 else ''} and alight at {alight} ({self.stations[alight].codes[line.id]}).",
                "accessibility": "Station lift and platform-gap conditions are not verified.",
                "serviceNote": line.note,
                "coordinates": points if len(points) > 1 else [],
                "geometryType": "STATION_SCHEMATIC",
                "geometryNote": STATION_SCHEMATIC_NOTE,
                "fromCoordinate": self.stations[board].point,
                "toCoordinate": self.stations[alight].point,
                "steps": [],
                "source": "MRT_NETWORK_GRAPH",
                "dataStatus": STATIC,
            })
        return legs

    def public_lines(self):
        return [
            {**line.public(), "stations": [{"code": code, "name": name, "lat": self.stations[name].lat, "lng": self.stations[name].lng}
                                           for code, name in line.stations]}
            for line in self.lines.values()
        ]
