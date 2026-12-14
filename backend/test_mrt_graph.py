import json
import re

from config import DATA_DIR
from engine import LOCATION_CATALOG
from mrt_graph import MRTNetwork

network = MRTNetwork(location_catalog=LOCATION_CATALOG, disabled_lines=set())
RAW = json.loads((DATA_DIR / "mrt_network.json").read_text(encoding="utf-8"))
OSM = {item["name"]: item for item in json.loads((DATA_DIR / "osm_station_refs.json").read_text(encoding="utf-8"))["stations"]}


def test_every_station_has_real_coordinates():
    assert all(station.point for station in network.stations.values())


def test_station_codes_match_openstreetmap_refs_where_mapped():
    checked = 0
    for line in RAW["lines"]:
        for code, name in line["stations"]:
            if name in OSM:
                assert code in OSM[name]["codes"], f"{name} {code} not in OSM refs {OSM[name]['codes']}"
                checked += 1
    assert checked > 120


def test_adjacent_stations_have_consecutive_code_order_within_each_line():
    for line in RAW["lines"]:
        numbers = [int(re.sub(r"\D", "", code)) for code, _ in line["stations"] if code.startswith(line["code"])]
        assert numbers == sorted(numbers) or line["id"] in {"CGL", "CCLP"}


def test_transfers_only_at_stations_served_by_multiple_lines():
    for origin, destination in [("Bukit Panjang", "Changi Airport"), ("Woodlands North", "HarbourFront"),
                                ("Joo Koon", "Punggol Coast"), ("Marina South Pier", "Bayshore")]:
        for objective in ("fastest", "fewest-transfers"):
            path = network.shortest_path(origin, destination, objective)
            for leg in network.legs_for_path(path):
                if leg["mode"] == "Transfer":
                    assert network.is_interchange(leg["from"])
                    assert leg["fromLine"]["id"] != leg["toLine"]["id"]


def test_mrt_legs_follow_graph_adjacency():
    path = network.shortest_path("Joo Koon", "Punggol Coast", "fastest")
    for left, right in zip(path.states, path.states[1:]):
        if left[1] == right[1]:
            assert right in network.adjacency[left]
        else:
            assert left[0] == right[0]


def test_ride_ending_at_line_terminal_counts_stops_correctly():
    path = network.shortest_path("Outram Park", "HarbourFront", "fewest-transfers")
    leg = next(leg for leg in network.legs_for_path(path) if leg["mode"] == "MRT")
    assert leg["stops"] >= 1
    assert leg["direction"] == "towards HarbourFront"


def test_fewest_transfers_objective_never_has_more_changes_than_fastest():
    for origin, destination in [("Bukit Panjang", "Changi Airport"), ("Tuas Link", "Woodlands North")]:
        fastest = network.shortest_path(origin, destination, "fastest")
        fewest = network.shortest_path(origin, destination, "fewest-transfers")
        assert fewest.transfers <= fastest.transfers
        assert fastest.minutes <= fewest.minutes


def test_disabled_lines_are_excluded_from_routing():
    without_ccl = MRTNetwork(location_catalog=LOCATION_CATALOG, disabled_lines={"CCL", "CCLP"})
    assert "Keppel" not in without_ccl.stations
    assert "CCL" not in without_ccl.lines_at("Paya Lebar")
