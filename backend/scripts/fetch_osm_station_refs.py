"""Snapshot Singapore MRT station reference codes and coordinates from OpenStreetMap.

Run from the backend folder:  python scripts/fetch_osm_station_refs.py
Writes data/osm_station_refs.json (OpenStreetMap contributors, ODbL 1.0).
The snapshot is used to verify the hand-authored MRT graph and to supply
coordinates for graph stations that are missing from singapore_locations.json.
"""
from datetime import date
import json
import os
from pathlib import Path
import re

import httpx

OVERPASS_URL = os.getenv("OVERPASS_URL", "https://overpass-api.de/api/interpreter")
QUERY = """
[out:json][timeout:90][bbox:1.15,103.6,1.48,104.1];
(
  node["railway"="station"]["ref"];
  way["railway"="station"]["ref"];
  node["public_transport"="station"]["ref"];
  way["public_transport"="station"]["ref"];
);
out center tags;
"""
CODE = re.compile(r"\b([A-Z]{2})(\d{1,2})\b")


def main():
    response = httpx.post(OVERPASS_URL, data={"data": QUERY}, timeout=120,
                          headers={"User-Agent": "mobilink-station-snapshot/1.0"})
    response.raise_for_status()
    stations = {}
    for element in response.json().get("elements", []):
        tags = element.get("tags", {})
        name = (tags.get("name:en") or tags.get("name") or "").strip()
        ref = tags.get("ref", "")
        codes = sorted({f"{a}{b}" for a, b in CODE.findall(ref.replace(" ", ""))})
        if not name or not codes:
            continue
        name = re.sub(r"\s+(MRT|LRT)(\s+Station)?$", "", name)
        entry = stations.setdefault(name, {"name": name, "codes": [], "lat": element.get("lat", element.get("center", {}).get("lat")), "lng": element.get("lon", element.get("center", {}).get("lon"))})
        entry["codes"] = sorted(set(entry["codes"]) | set(codes))
    output = {
        "source": "OpenStreetMap contributors via Overpass API",
        "license": "ODbL-1.0",
        "snapshotDate": date.today().isoformat(),
        "stations": sorted(stations.values(), key=lambda item: item["name"]),
    }
    target = Path(__file__).resolve().parents[1] / "data" / "osm_station_refs.json"
    target.write_text(json.dumps(output, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {len(stations)} stations to {target}")


if __name__ == "__main__":
    main()
