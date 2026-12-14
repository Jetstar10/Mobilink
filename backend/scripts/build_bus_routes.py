"""Build road geometry for MOBILINK's *simulated* demonstration bus services.

Run from the backend folder:  python scripts/build_bus_routes.py
The services (D1, D2, D3) are fictional demonstration services. Their stops are
placed at real MRT station locations so they are easy to recognise, and the path
between stops is routed on the OpenStreetMap road network (OSRM car profile) so
buses move along real roads. Real bus routes and stops require LTA DataMall
(BusRoutes / BusStops) and are not represented here.
"""
from datetime import date
import json
import os
from pathlib import Path

import httpx

ROUTER = os.getenv("OSM_CAR_ROUTER_URL", "https://routing.openstreetmap.de/routed-car/route/v1/driving")
SERVICES = [
    {"service": "D1", "name": "Demo service D1 · Tampines – Mattar",
     "stations": ["Tampines", "Tampines West", "Bedok Reservoir", "Bedok North", "Kaki Bukit", "Ubi", "MacPherson", "Mattar"]},
    {"service": "D2", "name": "Demo service D2 · Bugis – Bedok",
     "stations": ["Bugis", "Lavender", "Kallang", "Aljunied", "Paya Lebar", "Eunos", "Kembangan", "Bedok"]},
    {"service": "D3", "name": "Demo service D3 · Jurong East – Queenstown",
     "stations": ["Jurong East", "Clementi", "Dover", "Buona Vista", "Commonwealth", "Queenstown"]},
]


def main():
    backend = Path(__file__).resolve().parents[1]
    catalog = json.loads((backend / "singapore_locations.json").read_text(encoding="utf-8"))
    points = {s["name"]: [s["lat"], s["lng"]] for s in catalog["stations"] if s["mode"] == "MRT"}
    routes = []
    for service in SERVICES:
        stops = [{"id": f"{service['service']}-{index + 1}", "name": f"Near {name} MRT", "lat": points[name][0], "lng": points[name][1]}
                 for index, name in enumerate(service["stations"])]
        coordinates = ";".join(f"{stop['lng']},{stop['lat']}" for stop in stops)
        response = httpx.get(f"{ROUTER}/{coordinates}", params={"overview": "full", "geometries": "geojson"}, timeout=30)
        response.raise_for_status()
        route = response.json()["routes"][0]
        routes.append({
            "service": service["service"], "name": service["name"], "stops": stops,
            "geometry": [[round(lat, 6), round(lng, 6)] for lng, lat in route["geometry"]["coordinates"]],
            "lengthMetres": round(route["distance"]),
        })
        print(service["service"], len(route["geometry"]["coordinates"]), "points", round(route["distance"]), "m")
    output = {
        "dataStatus": "SIMULATED",
        "description": "Fictional demonstration services. Stops are placed at MRT station locations; paths follow OpenStreetMap roads (OSRM car routing).",
        "geometrySource": "OpenStreetMap contributors (ODbL) via OSRM car routing",
        "builtOn": date.today().isoformat(),
        "routes": routes,
    }
    (backend / "data" / "simulated_bus_routes.json").write_text(json.dumps(output, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
