import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

import main
from engine import MobilitySimulation
from providers import ProviderError, ProviderNotConfigured
from providers.lta import LTADataMallClient
from providers.onemap import OneMapTransitProvider
from test_support import FixtureWalkingRouter

SAMPLE = json.loads((Path(__file__).parent / "tests_fixtures" / "onemap_pt_sample.json").read_text(encoding="utf-8"))


class FakeResponse:
    def __init__(self, payload, status=200):
        self.payload = payload
        self.status_code = status

    def raise_for_status(self):
        if self.status_code >= 400:
            request = httpx.Request("GET", "https://example.test")
            raise httpx.HTTPStatusError("error", request=request, response=httpx.Response(self.status_code, request=request))

    def json(self):
        return self.payload


def test_onemap_request_contract_and_parsing():
    calls = []

    def fake_get(url, params, headers, timeout):
        calls.append((url, params, headers))
        return FakeResponse(SAMPLE)

    provider = OneMapTransitProvider(access_token="token-123", http_get=fake_get)
    itineraries = provider.plan([1.320981, 103.84415], [1.326762, 103.8559], max_walk_distance=800)
    url, params, headers = calls[0]
    assert url == "https://www.onemap.gov.sg/api/public/routingsvc/route"
    assert headers["Authorization"] == "Bearer token-123"
    assert params["routeType"] == "pt" and params["mode"] == "TRANSIT"
    assert params["start"] == "1.320981,103.84415" and params["maxWalkDistance"] == "800"
    assert len(params["date"]) == 10 and params["date"][2] == "-"
    first = itineraries[0]
    assert [leg["mode"] for leg in first["legs"]] == ["Walk", "Bus", "Walk"]
    bus = first["legs"][1]
    assert bus["service"] == "124" and bus["board"]["code"] == "50111"
    assert len(bus["coordinates"]) > 5 and 1.2 < bus["coordinates"][0][0] < 1.5
    assert first["fare"] == 0.99


def test_onemap_without_credentials_is_not_configured():
    provider = OneMapTransitProvider(access_token=None, email=None, password=None)
    provider._token = None
    with pytest.raises(ProviderNotConfigured):
        provider.plan([1.3, 103.8], [1.31, 103.81])


def test_onemap_http_failure_is_a_provider_error():
    provider = OneMapTransitProvider(access_token="x", http_get=lambda *a, **k: FakeResponse({}, 500))
    with pytest.raises(ProviderError, match="HTTP 500"):
        provider.plan([1.3, 103.8], [1.31, 103.81])


def test_onemap_itineraries_get_whole_journey_constraints_and_fare():
    provider = OneMapTransitProvider(access_token="x", http_get=lambda *a, **k: FakeResponse(SAMPLE))
    sim = MobilitySimulation(walking_router=FixtureWalkingRouter(), transit_provider=provider)
    sim.transit_provider_name = "onemap"
    result = sim.plan({"origin": "1.320981, 103.84415", "destination": "1.326762, 103.8559",
                       "profile": {"walkingDistance": 500, "maxTotalWalk": 1000, "maxCost": 5}})
    route = result["alternatives"][0]
    assert result["provider"] == "ONEMAP"
    assert route["cost"] == 0.99 and route["fareStatus"] == "ESTIMATED"
    assert route["accessibilityStatus"] == "UNKNOWN"
    strict = sim.plan({"origin": "1.320981, 103.84415", "destination": "1.326762, 103.8559",
                       "profile": {"walkingDistance": 400}})
    assert strict["recommendedId"] == "no-match"  # 449 m first walk exceeds 400 m


def test_onemap_failure_in_production_is_an_error_not_a_simulation(monkeypatch):
    provider = OneMapTransitProvider(access_token="x", http_get=lambda *a, **k: FakeResponse({}, 503))
    sim = MobilitySimulation(walking_router=FixtureWalkingRouter(), transit_provider=provider)
    sim.transit_provider_name = "onemap"
    monkeypatch.setenv("MOBILINK_ENV", "production")
    with pytest.raises(ProviderError):
        sim.plan({"origin": "Jurong East", "destination": "Bugis", "profile": {}})
    monkeypatch.delenv("MOBILINK_ENV")
    result = sim.plan({"origin": "Jurong East", "destination": "Bugis", "profile": {}})
    assert "OneMap routing failed" in result["providerNotice"]


def test_lta_bus_arrival_contract():
    calls = []
    payload = {"BusStopCode": "83139", "Services": [{"ServiceNo": "15", "Operator": "GAS",
               "NextBus": {"EstimatedArrival": "2026-12-14T16:41:48+08:00", "Monitored": 1, "Latitude": "1.31", "Longitude": "103.9",
                           "Load": "SEA", "Feature": "WAB", "Type": "SD"},
               "NextBus2": {"EstimatedArrival": "", "Monitored": 0, "Load": "", "Feature": "", "Type": ""}}]}

    def fake_get(url, params, headers, timeout):
        calls.append((url, params, headers))
        return FakeResponse(payload)

    client = LTADataMallClient(account_key="key", http_get=fake_get)
    result = client.bus_arrivals("83139")
    url, params, headers = calls[0]
    assert url == "https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival"
    assert params == {"BusStopCode": "83139"} and headers["AccountKey"] == "key"
    bus = result["services"][0]["nextBuses"]
    assert len(bus) == 1 and bus[0]["loadLabel"] == "Seats available" and bus[0]["wheelchairAccessible"] is True
    assert result["dataStatus"] == "LIVE"


def test_bus_arrivals_endpoint_is_unavailable_without_key(monkeypatch):
    monkeypatch.setattr(main, "lta_client", LTADataMallClient(account_key=None))
    main.lta_client.account_key = None
    response = TestClient(main.app).get("/api/transport/bus-arrivals/83139")
    assert response.status_code == 503
    assert response.json()["detail"]["dataStatus"] == "UNAVAILABLE"


def test_production_disables_simulation_and_admin_without_token(monkeypatch):
    client = TestClient(main.app)
    monkeypatch.setenv("MOBILINK_ENV", "production")
    assert client.get("/api/transport/buses").status_code == 503
    assert client.post("/api/simulation/scenario", json={"type": "RESET"}).status_code == 503
    monkeypatch.setenv("MOBILINK_ENABLE_SIMULATION", "true")
    assert client.get("/api/transport/buses").status_code == 200
    assert client.post("/api/simulation/scenario", json={"type": "RESET"}).status_code == 503
    monkeypatch.setenv("ADMIN_API_TOKEN", "secret")
    assert client.post("/api/simulation/scenario", json={"type": "RESET"}).status_code == 401
    ok = client.post("/api/simulation/scenario", json={"type": "RESET"}, headers={"Authorization": "Bearer secret"})
    assert ok.status_code == 200
