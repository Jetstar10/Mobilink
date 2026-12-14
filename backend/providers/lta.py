"""LTA DataMall adapter (API User Guide v6.11, 30 Oct 2026).

  Bus Arrival: GET https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival?BusStopCode=83139[&ServiceNo=15]
  Bus Stops:   GET https://datamall2.mytransport.sg/ltaodataservice/BusStops?$skip=0   (500 records per page)
  Header:      AccountKey: <key>
Load values: SEA (seats available), SDA (standing available), LSD (limited standing).
Feature "WAB" = wheelchair-accessible bus. Monitored 1 = location-based estimate, 0 = schedule.
"""
import os

import httpx

from config import LIVE, iso_now
from providers import ProviderError, ProviderNotConfigured

DATAMALL_BASE_URL = "https://datamall2.mytransport.sg/ltaodataservice"
LOAD_LABELS = {"SEA": "Seats available", "SDA": "Standing available", "LSD": "Limited standing"}
TYPE_LABELS = {"SD": "Single deck", "DD": "Double deck", "BD": "Bendy"}


class LTADataMallClient:
    name = "LTA_DATAMALL"

    def __init__(self, account_key=None, base_url=None, http_get=None):
        self.account_key = account_key or os.getenv("LTA_ACCOUNT_KEY") or None
        self.base_url = (base_url or os.getenv("LTA_DATAMALL_BASE_URL", DATAMALL_BASE_URL)).rstrip("/")
        self._get = http_get or httpx.get

    @property
    def configured(self):
        return bool(self.account_key)

    def _request(self, path, params):
        if not self.account_key:
            raise ProviderNotConfigured("Live bus data needs an LTA DataMall AccountKey (set LTA_ACCOUNT_KEY).")
        try:
            response = self._get(f"{self.base_url}/{path}", params=params,
                                 headers={"AccountKey": self.account_key, "accept": "application/json"}, timeout=15)
            response.raise_for_status()
            return response.json()
        except httpx.HTTPStatusError as error:
            raise ProviderError(f"LTA DataMall returned HTTP {error.response.status_code}.") from error
        except (httpx.HTTPError, ValueError) as error:
            raise ProviderError("LTA DataMall could not be reached or returned unreadable data.") from error

    @staticmethod
    def _next_bus(raw):
        if not raw or not raw.get("EstimatedArrival"):
            return None
        load = raw.get("Load") or ""
        return {
            "estimatedArrival": raw.get("EstimatedArrival"),
            "monitored": raw.get("Monitored") == 1,
            "basis": "Bus location" if raw.get("Monitored") == 1 else "Timetable",
            "load": load,
            "loadLabel": LOAD_LABELS.get(load, "Unknown"),
            "wheelchairAccessible": raw.get("Feature") == "WAB",
            "vehicleType": TYPE_LABELS.get(raw.get("Type") or "", "Unknown"),
            "lat": float(raw["Latitude"]) if raw.get("Latitude") not in (None, "", "0", 0) else None,
            "lng": float(raw["Longitude"]) if raw.get("Longitude") not in (None, "", "0", 0) else None,
        }

    def bus_arrivals(self, bus_stop_code, service_no=None):
        code = str(bus_stop_code).strip()
        if not (code.isdigit() and len(code) == 5):
            raise ValueError("Bus stop codes are 5 digits.")
        params = {"BusStopCode": code}
        if service_no:
            params["ServiceNo"] = str(service_no)
        payload = self._request("v3/BusArrival", params)
        services = []
        for service in payload.get("Services") or []:
            services.append({
                "serviceNo": service.get("ServiceNo"),
                "operator": service.get("Operator"),
                "nextBuses": [bus for bus in (self._next_bus(service.get(key)) for key in ("NextBus", "NextBus2", "NextBus3")) if bus],
            })
        return {"busStopCode": code, "services": services, "dataStatus": LIVE, "source": self.name, "retrievedAt": iso_now()}

    def bus_stops(self, skip=0):
        payload = self._request("BusStops", {"$skip": int(skip)})
        return [{"code": item.get("BusStopCode"), "road": item.get("RoadName"), "description": item.get("Description"),
                 "lat": item.get("Latitude"), "lng": item.get("Longitude")} for item in payload.get("value") or []]
