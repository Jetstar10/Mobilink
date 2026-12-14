import main
from fastapi.testclient import TestClient
from main import app
from engine import MobilitySimulation
from routing import WalkingRouteError
from test_support import FixtureWalkingRouter

client = TestClient(app)


def make_sim():
    return MobilitySimulation(walking_router=FixtureWalkingRouter())


def route_by_id(result, route_id):
    return next(route for route in result["alternatives"] if route["id"] == route_id)


def recommended(result):
    return route_by_id(result, result["recommendedId"])


def test_health():
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["mode"] == "SIMULATION"
    assert "busArrivals" in response.json()["providers"]


def test_map_includes_mrt_and_lrt_station_coordinates_with_clear_data_sources():
    data = client.get("/api/map").json()
    assert len(data["stations"]) == 184
    assert sum(station["type"] == "MRT" for station in data["stations"]) == 144
    assert sum(station["type"] == "LRT" for station in data["stations"]) == 40
    assert data["sources"] == {"locations": "SIMULATED", "stations": "OPENSTREETMAP"}
    macpherson = next(station for station in data["stations"] if station["name"] == "MacPherson MRT")
    assert macpherson["status"] == "Location only · no live service status"
    assert macpherson["codes"] == "CC10 / DT26"


def test_accessibility_is_never_claimed_and_unknown_is_not_inaccessible():
    result = make_sim().plan({"origin": "Jurong East", "destination": "Bugis",
                              "profile": {"wheelchair": True, "stepFree": True, "walkingDistance": 500}})
    for route in result["alternatives"]:
        assert "accessible" not in route
        assert route["accessibilityStatus"] == "UNKNOWN"
        assert any("Unknown does not mean inaccessible" in detail for detail in route["details"])
        assert any("not verified" in detail for detail in route["details"])
    assert "not verified" in result["recommendationReason"]


def test_tampines_mall_to_macpherson_cc_uses_direct_downtown_line():
    result = make_sim().plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                              "profile": {"walkingDistance": 800, "maxTotalWalk": 1500}})
    route = recommended(result)
    assert route["mapAvailable"] is True
    mrt_legs = [leg for leg in route["legs"] if leg["mode"] == "MRT"]
    assert route["transfers"] == 0
    assert len(mrt_legs) == 1
    leg = mrt_legs[0]
    assert leg["line"]["code"] == "DT" and leg["line"]["colour"] == "#005EC4"
    assert leg["board"] == {"name": "Tampines", "code": "DT32"}
    assert leg["alight"]["name"] in {"Mattar", "MacPherson"}
    assert leg["direction"] == "towards Bukit Panjang"
    assert leg["nextStation"] == "Tampines West"
    assert [stop["code"] for stop in leg["intermediateStations"]][:2] == ["DT31", "DT30"]
    assert leg["stops"] == len(leg["intermediateStations"]) + 1
    assert route["legs"][0]["mode"] == "Walk" and route["legs"][0]["from"] == "Tampines Mall"
    assert route["legs"][-1]["to"] == "MacPherson Community Club"
    assert not any(leg["mode"] == "Bus" for leg in route["legs"])


def test_downtown_to_east_west_interchange_instructions():
    result = make_sim().plan({"origin": "Rochor", "destination": "Kallang", "profile": {}})
    route = recommended(result)
    transfer = next(leg for leg in route["legs"] if leg["mode"] == "Transfer")
    assert transfer["instruction"] == "Change trains at Bugis"
    assert transfer["fromLine"]["code"] == "DT" and transfer["fromLine"]["stationCode"] == "DT14"
    assert transfer["toLine"]["code"] == "EW" and transfer["toLine"]["stationCode"] == "EW12"
    assert transfer["toLine"]["colour"] == "#009645"
    assert transfer["nextDirection"] == "towards Pasir Ris"
    assert transfer["stepFree"] == "UNKNOWN"
    assert transfer["walkingTime"] is None and "not available" in transfer["walkingNote"]
    ew_leg = route["legs"][route["legs"].index(transfer) + 1]
    assert ew_leg["board"]["code"] == "EW12" and ew_leg["alight"]["code"] == "EW10"
    assert [stop["name"] for stop in ew_leg["intermediateStations"]] == ["Lavender"]


def test_multiple_line_changes_are_explained_in_order():
    result = make_sim().plan({"origin": "Bukit Panjang", "destination": "Changi Airport",
                              "profile": {"transferTolerance": 3, "walkingDistance": 1500}})
    fastest = route_by_id(result, "fastest")
    transfers = [leg for leg in fastest["legs"] if leg["mode"] == "Transfer"]
    assert len(transfers) == fastest["transfers"] >= 2
    lines = [leg["line"]["id"] for leg in fastest["legs"] if leg["mode"] == "MRT"]
    assert len(lines) == len(transfers) + 1
    for transfer, previous, following in zip(transfers, lines, lines[1:]):
        assert transfer["fromLine"]["id"] == previous and transfer["toLine"]["id"] == following


def test_transfer_tolerance_is_enforced():
    result = make_sim().plan({"origin": "Bukit Panjang", "destination": "Changi Airport",
                              "profile": {"transferTolerance": 0, "walkingDistance": 1500}})
    assert all(route["transfers"] == 0 for route in result["alternatives"] if route["id"] != "no-match")


def test_continuous_and_total_walking_are_both_enforced_for_the_whole_journey():
    sim = make_sim()
    # Each walk is short enough on its own, but the two walks together exceed the total limit.
    result = sim.plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                       "profile": {"maxContinuousWalk": 800, "maxTotalWalk": 300}})
    assert result["recommendedId"] == "no-match"
    assert any("whole trip" in reason for item in result["excluded"] for reason in item["reasons"])
    loose = sim.plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                      "profile": {"maxContinuousWalk": 800, "maxTotalWalk": 2000}})
    route = recommended(loose)
    assert route["longestWalk"] <= 800 and route["walking"] <= 2000
    assert any("Longest single walk" in line for line in route["qualification"])
    assert any("Total walking" in line for line in route["qualification"])


def test_no_match_explains_walking_limit():
    walk_limited = make_sim().plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                                    "profile": {"walkingDistance": 50}})["alternatives"][0]
    assert walk_limited["id"] == "no-match"
    assert "walking limit" in walk_limited["label"].lower()
    assert "walking-distance limit" in walk_limited["mapMessage"].lower()
    assert "50 m" in walk_limited["mapMessage"]
    assert walk_limited["rejected"]


def test_fare_is_unavailable_not_invented():
    route = recommended(make_sim().plan({"origin": "Jurong East", "destination": "Bugis", "profile": {"maxCost": 1}}))
    assert route["cost"] is None and route["fareStatus"] == "UNAVAILABLE"
    assert any("could not be checked" in detail for detail in route["details"])


def test_walking_geometry_and_turn_steps_are_preserved_from_the_osm_router():
    router = FixtureWalkingRouter()
    sim = MobilitySimulation(walking_router=router)
    route = recommended(sim.plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                                  "profile": {"walkingDistance": 800, "maxTotalWalk": 1500}}))
    walk = route["legs"][0]
    routed = router.route(walk["fromCoordinate"], walk["toCoordinate"])
    assert walk["coordinates"] == routed["coordinates"]
    assert [step["instruction"] for step in walk["steps"]] == [step["instruction"] for step in routed["steps"]]
    assert walk["distance"] == routed["distance"]
    assert walk["source"] == "OPENSTREETMAP_FOOT"


def test_offline_catalog_resolves_macpherson():
    sim = make_sim()
    name, point = sim._resolve_journey_point("MacPherson CC")
    assert name == "MacPherson Community Club"
    assert point == [1.323509, 103.8846205]
    assert sim._resolve_journey_point("MacPherson MRT Station")[0] == "MacPherson"


def test_named_coordinate_places_keep_their_labels_when_planning():
    sim = make_sim()
    assert sim._resolve_journey_point("My location (1.33290, 103.74260)") == ("My location", [1.3329, 103.7426])
    result = sim.plan({"origin": "My location (1.33290, 103.74260)", "destination": "Suntec City (1.30110, 103.85610)",
                       "profile": {"walkingDistance": 1000, "maxTotalWalk": 2000}})
    route = recommended(result)
    assert route["legs"][0]["from"] == "My location"
    assert route["legs"][-1]["to"] == "Suntec City"


def test_walking_router_failure_is_reported_to_the_passenger(monkeypatch):
    class FailedWalkingRouter:
        def route(self, start, end):
            raise WalkingRouteError("The walking-route service could not be reached. Please try again.")

    monkeypatch.setattr(main.simulation, "walking_router", FailedWalkingRouter())
    response = client.post("/api/journey/plan", json={"origin": "1.33290, 103.74260", "destination": "1.30110, 103.85610"})
    assert response.status_code == 502
    assert response.json()["detail"] == "The walking-route service could not be reached. Please try again."


def test_unknown_text_destination_is_not_given_fake_map_coordinates():
    result = make_sim().plan({"origin": "Jurong East", "destination": "An unknown address", "profile": {}})
    assert all(route["mapAvailable"] is False for route in result["alternatives"])
    assert all(route["mapMessage"] for route in result["alternatives"])
    assert all(route["legs"] == [] for route in result["alternatives"])
    assert "destination" in result["alternatives"][0]["mapMessage"]


def test_verified_report_near_walk_produces_warning():
    sim = make_sim()
    report = sim.add_report({"category": "Blocked footpath", "description": "Hoarding across the footpath",
                             "location": "Outside Tampines Mall", "lat": 1.3525404, "lng": 103.9447233})
    sim.update_report(report["id"], "UNDER_REVIEW")
    unverified = recommended(sim.plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                                       "profile": {"walkingDistance": 800, "maxTotalWalk": 1500}}))
    assert not any("Hoarding" in warning or "Blocked footpath" in warning for warning in unverified["warnings"])
    sim.update_report(report["id"], "VERIFIED")
    verified = recommended(sim.plan({"origin": "Tampines Mall", "destination": "MacPherson CC",
                                     "profile": {"walkingDistance": 800, "maxTotalWalk": 1500}}))
    assert any("Blocked footpath" in warning and "cannot reroute" in warning for warning in verified["warnings"])


def test_lift_and_disruption_scenarios():
    sim = make_sim()
    sim.trigger("LIFT_BREAKDOWN")
    assert sim.mrt()[0]["lift"] == "Out of service"
    sim.trigger("TRAIN_DISRUPTION")
    assert sim.mrt()[1]["crowding"] == "High"


def test_simulation_reset_restores_control_but_keeps_durable_reports():
    sim = make_sim()
    sim.control("pause")
    sim.control("4")
    sim.control("high")
    sim.trigger("LIFT_BREAKDOWN")
    report = sim.add_report({"category": "Blocked footpath", "description": "Temporary", "location": "Test place"})
    status = sim.control("reset")
    assert (status["running"], status["speed"], status["demand"]) == (True, 1, "Normal")
    assert sim.mrt()[0]["lift"] == "Operational"
    assert report["id"] in [item["id"] for item in sim.reports()]


def test_seat_scenarios_and_prediction():
    sim = make_sim()
    sim.trigger("SEATS_OCCUPIED", "D1-A")
    bus = next(bus for bus in sim.buses() if bus["id"] == "D1-A")
    assert all(seat["state"] == "OCCUPIED" for seat in bus["layout"]["prioritySeats"])
    assert all(seat["state"] == "OCCUPIED" for seat in bus["seats"])
    assert sim.predict("D1-A")["probability"] == 0
    assert sim.predict("D1-A")["source"] == "ESTIMATED"
    assert sim.seat_status()["source"] == "SIMULATED"


def test_admin_scenario_api_updates_passenger_bus_feed():
    response = client.post("/api/simulation/scenario", json={"type": "BAY_OCCUPIED", "busId": "D2-B"})
    assert response.status_code == 200
    bus = next(bus for bus in client.get("/api/transport/buses").json()["buses"] if bus["id"] == "D2-B")
    assert all(bay["state"] == "OCCUPIED" for bay in bus["layout"]["wheelchairBays"])
    assert bus["dataStatus"] == "SIMULATED" and "not live" in bus["disclaimer"]
    assert client.post("/api/simulation/scenario", json={"type": "BAY_OCCUPIED", "busId": "NOPE"}).status_code == 404
    client.post("/api/simulation/scenario", json={"type": "RESET"})


def test_admin_scenario_is_pushed_over_websocket():
    with client.websocket_connect("/ws") as socket:
        client.post("/api/simulation/scenario", json={"type": "SEATS_AVAILABLE", "busId": "D1-A"})
        event = socket.receive_json()
    assert event["type"] == "simulation-updated" and event["busId"] == "D1-A"
    client.post("/api/simulation/scenario", json={"type": "RESET"})


def test_analytics_are_computed_not_hard_coded():
    sim = make_sim()
    sim.trigger("SEATS_OCCUPIED", "D1-A")
    data = sim.analytics()
    assert 0 <= data["prioritySeatOccupancy"] <= 100
    assert data["history"]
    assert data["liftOutages"] == 0
    sim.trigger("LIFT_BREAKDOWN")
    assert sim.analytics()["liftOutages"] == 1
    assert data["underservedAreas"]["dataStatus"] == "SIMULATED"
    assert data["sources"]["occupancy"] == "SIMULATED"


def test_mrt_network_endpoint_lists_official_colours():
    data = client.get("/api/transport/mrt-network").json()
    colours = {line["id"]: line["colour"] for line in data["lines"]}
    assert colours["NSL"] == "#D42E12" and colours["EWL"] == "#009645" and colours["NEL"] == "#9900AA"
    assert colours["CCL"] == "#FA9E0D" and colours["DTL"] == "#005EC4" and colours["TEL"] == "#9D5B25"
    assert data["dataStatus"] == "STATIC"


def test_station_to_station_trip_has_no_empty_walk_legs():
    result = make_sim().plan({"origin": "Bendemeer MRT", "destination": "Lavender MRT", "profile": {}})
    assert result["alternatives"][0]["mapAvailable"]
    for route in result["alternatives"]:
        assert all(leg["mode"] != "Walk" or leg["coordinates"] for leg in route["legs"])
        assert route["legs"][0]["mode"] == "MRT" and route["legs"][-1]["mode"] == "MRT"


def test_network_station_names_resolve_with_mrt_suffix():
    sim = make_sim()
    label, point = sim._resolve_journey_point("Bukit Panjang MRT")
    assert label == "Bukit Panjang" and point is not None
    assert sim._resolve_journey_point("Nowhere Imaginary MRT") == (None, None)
