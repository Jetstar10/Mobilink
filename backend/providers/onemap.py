"""OneMap public-transport routing adapter.

Contract (from the official OneMap API docs, onemap.gov.sg/apidocs):
  GET https://www.onemap.gov.sg/api/public/routingsvc/route
      ?start=<lat,lng>&end=<lat,lng>&routeType=pt&date=MM-DD-YYYY&time=HH:MM:SS
      &mode=TRANSIT&maxWalkDistance=<metres>&numItineraries=<1-3>
  Header: Authorization: Bearer <access token>
  Token:  POST https://www.onemap.gov.sg/api/auth/post/getToken {"email", "password"}
          -> {"access_token", "expiry_timestamp"}
Response: OpenTripPlanner-style plan.itineraries[].legs[] with legGeometry.points
(Google encoded polyline), intermediateStops, from/to {name, stopCode, lat, lon}
and an itinerary-level fare string.
"""
from datetime import datetime, timedelta, timezone
import os
import time

import httpx

from config import ESTIMATED
from geo import decode_polyline
from providers import ProviderError, ProviderNotConfigured

ONEMAP_BASE_URL = "https://www.onemap.gov.sg"
SINGAPORE_TZ = timezone(timedelta(hours=8))
OTP_RAIL_MODES = {"SUBWAY", "RAIL", "TRAM", "MONORAIL"}


class OneMapTransitProvider:
    name = "ONEMAP"

    def __init__(self, base_url=None, access_token=None, email=None, password=None, http_get=None, http_post=None):
        self.base_url = (base_url or os.getenv("ONEMAP_BASE_URL", ONEMAP_BASE_URL)).rstrip("/")
        self._token = access_token or os.getenv("ONEMAP_ACCESS_TOKEN") or None
        self._token_expiry = None
        self.email = email or os.getenv("ONEMAP_EMAIL") or None
        self.password = password or os.getenv("ONEMAP_PASSWORD") or None
        self._get = http_get or httpx.get
        self._post = http_post or httpx.post

    @property
    def configured(self):
        return bool(self._token or (self.email and self.password))

    def _access_token(self):
        if self._token and (self._token_expiry is None or self._token_expiry - 60 > time.time()):
            return self._token
        if not (self.email and self.password):
            raise ProviderNotConfigured("OneMap routing needs ONEMAP_ACCESS_TOKEN, or ONEMAP_EMAIL and ONEMAP_PASSWORD.")
        try:
            response = self._post(f"{self.base_url}/api/auth/post/getToken",
                                  json={"email": self.email, "password": self.password}, timeout=15)
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise ProviderError("Could not obtain a OneMap access token.") from error
        token = payload.get("access_token")
        if not token:
            raise ProviderError("OneMap did not return an access token.")
        self._token = token
        try:
            self._token_expiry = float(payload.get("expiry_timestamp"))
        except (TypeError, ValueError):
            self._token_expiry = None
        return token

    def plan(self, origin, destination, max_walk_distance=1000, num_itineraries=3, when=None):
        token = self._access_token()
        when = (when or datetime.now(SINGAPORE_TZ)).astimezone(SINGAPORE_TZ)
        params = {
            "start": f"{origin[0]},{origin[1]}",
            "end": f"{destination[0]},{destination[1]}",
            "routeType": "pt",
            "date": when.strftime("%m-%d-%Y"),
            "time": when.strftime("%H:%M:%S"),
            "mode": "TRANSIT",
            "maxWalkDistance": str(int(max_walk_distance)),
            "numItineraries": str(max(1, min(3, int(num_itineraries)))),
        }
        try:
            response = self._get(f"{self.base_url}/api/public/routingsvc/route", params=params,
                                 headers={"Authorization": f"Bearer {token}"}, timeout=20)
            response.raise_for_status()
            payload = response.json()
        except httpx.HTTPStatusError as error:
            raise ProviderError(f"OneMap routing returned HTTP {error.response.status_code}.") from error
        except (httpx.HTTPError, ValueError) as error:
            raise ProviderError("OneMap routing could not be reached or returned unreadable data.") from error
        itineraries = (payload.get("plan") or {}).get("itineraries") if isinstance(payload, dict) else None
        if not isinstance(itineraries, list):
            message = payload.get("error") if isinstance(payload, dict) else None
            raise ProviderError(f"OneMap returned no itineraries{': ' + str(message) if message else '.'}")
        return [self.parse_itinerary(item) for item in itineraries]

    # ------------------------------------------------------------------ parse
    @staticmethod
    def _point(place):
        try:
            return [float(place["lat"]), float(place["lon"])]
        except (KeyError, TypeError, ValueError):
            return None

    @classmethod
    def parse_itinerary(cls, itinerary):
        legs = []
        for raw in itinerary.get("legs", []):
            mode = str(raw.get("mode", "")).upper()
            geometry = (raw.get("legGeometry") or {}).get("points") or ""
            coordinates = decode_polyline(geometry) if geometry else []
            start, end = raw.get("from") or {}, raw.get("to") or {}
            leg = {
                "from": start.get("name", ""),
                "to": end.get("name", ""),
                "fromCoordinate": cls._point(start),
                "toCoordinate": cls._point(end),
                "coordinates": coordinates if len(coordinates) > 1 else [],
                "distance": round(float(raw.get("distance") or 0)),
                "duration": max(0, round(float(raw.get("duration") or 0) / 60)),
                "steps": [],
                "source": "ONEMAP",
                "dataStatus": ESTIMATED,
                "accessibility": "Accessibility of this leg is not verified by OneMap routing.",
            }
            if mode == "WALK":
                leg.update(mode="Walk", service="Walk", instruction="Follow the walking directions shown.")
                for step in raw.get("steps") or []:
                    direction = str(step.get("relativeDirection") or step.get("absoluteDirection") or "Continue").replace("_", " ").capitalize()
                    street = step.get("streetName") or ""
                    point = cls._point(step)
                    if point:
                        leg["steps"].append({"instruction": f"{direction} on {street}" if street else direction,
                                             "distance": round(float(step.get("distance") or 0)), "coordinate": point})
            else:
                is_rail = mode in OTP_RAIL_MODES
                route = raw.get("routeShortName") or raw.get("route") or ""
                leg.update(
                    mode="MRT" if is_rail else "Bus" if mode == "BUS" else mode.title(),
                    service=route or raw.get("routeLongName", ""),
                    routeLongName=raw.get("routeLongName", ""),
                    board={"name": start.get("name", ""), "code": start.get("stopCode") or start.get("stopId", "")},
                    alight={"name": end.get("name", ""), "code": end.get("stopCode") or end.get("stopId", "")},
                    intermediateStations=[{"name": stop.get("name", ""), "code": stop.get("stopCode", "")}
                                          for stop in raw.get("intermediateStops") or []],
                    stops=int(raw.get("numIntermediateStops") or len(raw.get("intermediateStops") or [])) + 1,
                    instruction=f"Take {('train ' if is_rail else 'bus ') + route} from {start.get('name', '')} to {end.get('name', '')}.",
                )
            legs.append(leg)
        fare = itinerary.get("fare")
        try:
            fare_value = round(float(fare), 2) if fare not in (None, "") else None
        except (TypeError, ValueError):
            fare_value = None
        return {
            "legs": legs,
            "duration": round(float(itinerary.get("duration") or 0) / 60),
            "walkDistance": round(float(itinerary.get("walkDistance") or 0)),
            "transfers": int(itinerary.get("transfers") or 0),
            "fare": fare_value,
        }
