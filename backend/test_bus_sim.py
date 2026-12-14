from bus_sim import BusSimulation


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_buses_move_along_route_over_time_and_pause_freezes_them():
    clock = FakeClock()
    sim = BusSimulation(clock=clock)
    first = {bus["id"]: (bus["lat"], bus["lng"]) for bus in sim.snapshot()}
    clock.now += 60
    second = {bus["id"]: (bus["lat"], bus["lng"]) for bus in sim.snapshot()}
    assert all(first[bus_id] != second[bus_id] for bus_id in first)
    sim.set_running(False)
    clock.now += 60
    paused = {bus["id"]: (bus["lat"], bus["lng"]) for bus in sim.snapshot()}
    assert paused == second


def test_speed_multiplier_advances_simulation_faster():
    clock = FakeClock()
    sim = BusSimulation(clock=clock)
    sim.set_speed(4)
    clock.now += 10
    sim.advance()
    assert sim.sim_seconds == 40


def test_bus_has_ordered_stops_upcoming_etas_and_full_layout():
    bus = BusSimulation(clock=FakeClock()).snapshot()[0]
    assert bus["service"] == "D1" and bus["dataStatus"] == "SIMULATED"
    assert len(bus["stops"]) == 8
    etas = [stop["etaMinutes"] for stop in bus["upcomingStops"]]
    assert etas == sorted(etas)
    layout = bus["layout"]
    assert len(layout["prioritySeats"]) == 4 and len(layout["regularSeats"]) == 20 and len(layout["wheelchairBays"]) == 2
    assert {door["id"] for door in layout["doors"]} == {"front", "middle"}
    assert layout["ramp"]["state"] == "OPERATIONAL"
    assert "not live" in layout["disclaimer"]


def test_overrides_apply_to_one_bus_only():
    sim = BusSimulation(clock=FakeClock())
    sim.override("D1-A", prioritySeats="OCCUPIED", ramp="FAULT", crowding=94)
    buses = {bus["id"]: bus for bus in sim.snapshot()}
    assert all(seat["state"] == "OCCUPIED" for seat in buses["D1-A"]["layout"]["prioritySeats"])
    assert buses["D1-A"]["layout"]["ramp"]["state"] == "FAULT"
    assert buses["D1-A"]["crowdLevel"] == "High"
    assert buses["D1-B"]["layout"]["ramp"]["state"] == "OPERATIONAL"
    sim.clear_overrides("D1-A")
    assert next(bus for bus in sim.snapshot() if bus["id"] == "D1-A")["layout"]["ramp"]["state"] == "OPERATIONAL"


def test_bus_positions_stay_on_route_geometry():
    from geo import point_to_polyline_m
    sim = BusSimulation(clock=FakeClock())
    for bus in sim.snapshot():
        geometry = sim.routes[bus["service"]]["geometry"]
        assert point_to_polyline_m([bus["lat"], bus["lng"]], geometry) < 5
