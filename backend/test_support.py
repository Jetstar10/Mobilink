from geo import haversine_m


class FixtureWalkingRouter:
    """Deterministic stand-in for the OSM foot router: 1.25 x straight-line distance."""

    def __init__(self, factor=1.25):
        self.factor = factor
        self.calls = []

    def route(self, start, end):
        self.calls.append((tuple(start), tuple(end)))
        distance = round(haversine_m(start, end) * self.factor)
        middle = [(start[0] + end[0]) / 2 + 0.0002, (start[1] + end[1]) / 2]
        return {
            "coordinates": [start, middle, end],
            "distance": distance,
            "duration": max(1, round(distance / 70)),
            "steps": [
                {"instruction": "Start walking", "distance": distance // 2, "coordinate": start},
                {"instruction": "Turn left on Footpath", "distance": distance - distance // 2, "coordinate": middle},
                {"instruction": "Arrive at your destination", "distance": 0, "coordinate": end},
            ],
            "startCoordinate": start,
            "endCoordinate": end,
            "source": "OPENSTREETMAP_FOOT",
        }
