import pytest

import routing
from routing import OSMFootRouter, WalkingRouteError


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def test_osm_foot_router_returns_geojson_geometry_and_steps(monkeypatch):
    payload = {
        "code": "Ok",
        "routes": [{
            "distance": 223.9,
            "duration": 201,
            "geometry": {
                "type": "LineString",
                "coordinates": [[103.742079, 1.332978], [103.74246, 1.332284], [103.742808, 1.332472]],
            },
            "legs": [{
                "steps": [
                    {"distance": 131.6, "name": "", "maneuver": {"type": "depart", "location": [103.742079, 1.332978]}},
                    {"distance": 92.3, "name": "Footpath", "maneuver": {"type": "turn", "modifier": "right", "location": [103.74246, 1.332284]}},
                ],
            }],
        }],
        "waypoints": [
            {"location": [103.742079, 1.332978]},
            {"location": [103.742808, 1.332472]},
        ],
    }

    def fake_get(url, params, timeout):
        assert url.endswith("/foot/103.743,1.3327;103.744,1.3331")
        assert params == {"overview": "full", "steps": "true", "geometries": "geojson"}
        assert timeout == 12
        return FakeResponse(payload)

    monkeypatch.setattr(routing.httpx, "get", fake_get)
    result = OSMFootRouter("https://router.example/route/v1").route(
        [1.3327, 103.743],
        [1.3331, 103.744],
    )

    assert result["coordinates"] == [
        [1.332978, 103.742079],
        [1.332284, 103.74246],
        [1.332472, 103.742808],
    ]
    assert result["distance"] == 224
    assert result["duration"] == 4
    assert result["steps"][1]["instruction"] == "Turn right on Footpath"
    assert result["startCoordinate"] == [1.332978, 103.742079]
    assert result["source"] == "OPENSTREETMAP_FOOT"


def test_osm_foot_router_surfaces_no_route(monkeypatch):
    monkeypatch.setattr(routing.httpx, "get", lambda *args, **kwargs: FakeResponse({"code": "NoRoute", "routes": []}))

    with pytest.raises(WalkingRouteError, match="No pedestrian route"):
        OSMFootRouter().route([1.3327, 103.743], [1.3331, 103.744])
