import math
import os

import httpx


DEFAULT_OSM_FOOT_ROUTER = "https://routing.openstreetmap.de/routed-foot/route/v1"


class WalkingRouteError(Exception):
    pass


class OSMFootRouter:
    def __init__(self, base_url=None):
        self.base_url = (base_url or os.getenv("OSM_FOOT_ROUTER_URL", DEFAULT_OSM_FOOT_ROUTER)).rstrip("/")

    def route(self, start, end):
        coordinates = f"{start[1]},{start[0]};{end[1]},{end[0]}"
        try:
            response = httpx.get(
                f"{self.base_url}/foot/{coordinates}",
                params={"overview": "full", "steps": "true", "geometries": "geojson"},
                timeout=12,
            )
            response.raise_for_status()
        except httpx.TimeoutException as error:
            raise WalkingRouteError("The walking-route service timed out. Please try again.") from error
        except httpx.HTTPStatusError as error:
            raise WalkingRouteError(f"The walking-route service returned HTTP {error.response.status_code}.") from error
        except httpx.RequestError as error:
            raise WalkingRouteError("The walking-route service could not be reached. Please try again.") from error

        try:
            payload = response.json()
        except ValueError as error:
            raise WalkingRouteError("The walking-route service returned an unreadable response.") from error

        if not isinstance(payload, dict):
            raise WalkingRouteError("The walking-route service returned an invalid response.")
        routes = payload.get("routes")
        if payload.get("code") != "Ok" or not isinstance(routes, list) or not routes:
            raise WalkingRouteError("No pedestrian route was found between these points.")

        route = routes[0]
        if not isinstance(route, dict):
            raise WalkingRouteError("The walking-route service returned an invalid route.")
        geometry = route.get("geometry", {})
        raw_coordinates = geometry.get("coordinates") if isinstance(geometry, dict) else None
        if not isinstance(raw_coordinates, list) or len(raw_coordinates) < 2:
            raise WalkingRouteError("The walking-route service returned no usable path geometry.")

        path = [self._lat_lng(point) for point in raw_coordinates]
        steps = []
        for leg in route.get("legs", []):
            for step in leg.get("steps", []):
                maneuver = step.get("maneuver", {})
                location = maneuver.get("location")
                if not location:
                    step_geometry = step.get("geometry", {})
                    step_coordinates = step_geometry.get("coordinates", []) if isinstance(step_geometry, dict) else []
                    location = step_coordinates[0] if step_coordinates else None
                if not location:
                    continue
                steps.append({
                    "instruction": self._instruction(maneuver, step.get("name", "")),
                    "distance": round(float(step.get("distance", 0))),
                    "coordinate": self._lat_lng(location),
                })

        waypoints = payload.get("waypoints") or []
        start_coordinate = self._waypoint(waypoints, 0, path[0])
        end_coordinate = self._waypoint(waypoints, 1, path[-1])
        return {
            "coordinates": path,
            "distance": round(float(route.get("distance", 0))),
            "duration": math.ceil(float(route.get("duration", 0)) / 60),
            "steps": steps,
            "startCoordinate": start_coordinate,
            "endCoordinate": end_coordinate,
            "source": "OPENSTREETMAP_FOOT",
        }

    @staticmethod
    def _lat_lng(point):
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            raise WalkingRouteError("The walking-route service returned invalid coordinates.")
        try:
            longitude, latitude = float(point[0]), float(point[1])
        except (TypeError, ValueError) as error:
            raise WalkingRouteError("The walking-route service returned invalid coordinates.") from error
        if not math.isfinite(latitude) or not math.isfinite(longitude):
            raise WalkingRouteError("The walking-route service returned invalid coordinates.")
        return [latitude, longitude]

    @classmethod
    def _waypoint(cls, waypoints, index, fallback):
        if index < len(waypoints):
            location = waypoints[index].get("location")
            if location:
                return cls._lat_lng(location)
        return fallback

    @staticmethod
    def _instruction(maneuver, name):
        maneuver_type = maneuver.get("type", "continue").replace("_", " ")
        modifier = maneuver.get("modifier", "")
        if maneuver_type == "depart":
            instruction = "Start walking"
        elif maneuver_type == "arrive":
            instruction = "Arrive at your destination"
        elif modifier:
            instruction = f"{maneuver_type.capitalize()} {modifier}"
        else:
            instruction = maneuver_type.capitalize()
        return f"{instruction} on {name}" if name else instruction
