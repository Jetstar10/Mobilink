# MOBILINK

An inclusive public-transport companion for Singapore, aimed at older adults and people with mobility needs. It plans trips over the real MRT network, routes walks over OpenStreetMap footpaths, and explains every leg in plain language. Data that is simulated, estimated or unknown is always labelled; nothing simulated is presented as a live operator feed.

See [docs/FEATURE_STATUS.md](docs/FEATURE_STATUS.md) for what is real, static, simulated or blocked by credentials, and [ARCHITECTURE.md](ARCHITECTURE.md) for the algorithms. Test evidence and screenshots are in [validation/REPORT.md](validation/REPORT.md).

## Applications

- `passenger-app`: React 19 + Vite passenger app (Leaflet maps, lazy-loaded Three.js / React Three Fiber and MapLibre 3D views)
- `admin-dashboard`: React operations dashboard (live analytics, report moderation, fleet scenarios)
- `backend`: FastAPI REST + WebSocket API
- `database/schema.sql`: PostgreSQL + PostGIS schema (reference; the running backend uses a JSON report store)
- `shared/illustrations/`: soft-clay SVG illustrations used by both front ends

## Run locally

Prerequisites: Python 3.11+, Node.js 20+.

```powershell
# 1. Backend  (API docs at http://localhost:8000/docs)
cd backend
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000

# 2. Passenger app  (http://localhost:5173)
cd passenger-app
npm install
npm run dev

# 3. Admin dashboard  (http://localhost:5174)
cd admin-dashboard
npm install
npm run dev -- --port 5174
```

Docker: `docker compose up backend`.

## Configuration

Set secrets as **environment variables** (or in your hosting provider's secret store). Never put keys or tokens in source files.

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `MOBILINK_ENV` | backend | `development` | `production` disables simulated endpoints (they return 503 "UNAVAILABLE") and turns provider failures into errors instead of fallbacks. |
| `MOBILINK_ENABLE_SIMULATION` | backend | on in development, off in production | Set `true` to allow the clearly labelled demo simulation in production. |
| `MOBILINK_DATA_DIR` | backend | `backend/data/runtime` | Where passenger reports (`reports.json`) are stored durably. |
| `ADMIN_API_TOKEN` | backend | unset | Bearer token required for admin actions (moderation, scenarios, simulation control). Unset + development = open demo; unset + production = admin actions disabled (503). |
| `TRANSIT_PROVIDER` | backend | `graph` | `graph` = MOBILINK's static MRT network graph. `onemap` = OneMap public-transport routing (needs credentials below). |
| `ONEMAP_ACCESS_TOKEN` | backend | unset | OneMap API token (sent as `Authorization: Bearer`). |
| `ONEMAP_EMAIL`, `ONEMAP_PASSWORD` | backend | unset | Alternative to a token: the backend requests one from `POST /api/auth/post/getToken` and renews it before expiry. |
| `ONEMAP_BASE_URL` | backend | `https://www.onemap.gov.sg` | Override for testing. |
| `LTA_ACCOUNT_KEY` | backend | unset | LTA DataMall key (sent as the `AccountKey` header). Enables live bus arrivals at `/api/transport/bus-arrivals/{stopCode}`. |
| `LTA_DATAMALL_BASE_URL` | backend | `https://datamall2.mytransport.sg/ltaodataservice` | Override for testing. |
| `OSM_FOOT_ROUTER_URL` | backend | public OSRM foot demo (`routing.openstreetmap.de/routed-foot`) | Walking router. Use a self-hosted or commercial OSRM for production traffic. |
| `OSM_CAR_ROUTER_URL` | backend scripts | public OSRM car demo | Used only by `scripts/build_bus_routes.py` to draw demo bus paths along real roads. |
| `OVERPASS_URL` | backend scripts | `https://overpass-api.de/api/interpreter` | Used only by `scripts/fetch_osm_station_refs.py`. |
| `MRT_DISABLED_LINES` | backend | unset | Comma-separated line ids (e.g. `TEL,CCLP`) to exclude from routing during closures. |
| `MRT_INCLUDE_UNVERIFIED_SEGMENTS` | backend | `false` | Include network segments marked as not yet verified. |
| `CORS_ALLOW_ORIGINS` | backend | `*` | Comma-separated allowed origins for production. |
| `VITE_API_URL` | both front ends | `http://localhost:8000` | Backend base URL, set at build time. |
| `VITE_PHOTON_SEARCH_API` | passenger | public Photon | Place-search endpoint. |
| `VITE_VECTOR_TILEJSON`, `VITE_MAP_STYLE_URL` | passenger | OpenFreeMap | Vector tiles for 3D buildings and the 3D map style. |

### Getting credentials (official sources)

- **OneMap** (Singapore Land Authority): register at <https://www.onemap.gov.sg/apidocs/register>; API reference at <https://www.onemap.gov.sg/apidocs/>. The routing endpoint used is `GET /api/public/routingsvc/route?routeType=pt&mode=TRANSIT&...`. Tokens expire after three days; supplying email/password lets the backend renew automatically.
- **LTA DataMall**: request an account key at <https://datamall.lta.gov.sg/content/datamall/en/request-for-api.html>; API user guide at <https://datamall.lta.gov.sg/content/datamall/en/dynamic-data.html>. Endpoints used: Bus Arrival v3, Bus Stops.

Without these credentials MOBILINK still works: trips use the static MRT graph (labelled STATIC/ESTIMATED), and live bus arrivals show "unavailable" rather than invented times.

## Data status labels

Every API object carries a `dataStatus`, and the apps show it as a badge:

| Label | Meaning in MOBILINK |
|---|---|
| **LIVE** | From an authoritative real-time feed (OneMap routing, LTA DataMall). Only shown when credentials are configured. |
| **STATIC** | Reference data checked into the repo: MRT network graph, station codes and colours, station coordinates (OpenStreetMap). |
| **REPORTED** | Passenger reports. They only affect trip advice after an admin marks them Verified. |
| **ESTIMATED** | Calculated values: ride time per stop, interchange allowance, walking time at 1.1 m/s. |
| **SIMULATED** | Demo buses D1–D3, seat/bay occupancy, crowding, lift status, planning scenario. |
| **UNKNOWN** | Not known: step-free access, interchange walking time, kerbs, slopes, surfaces, rest places. "Unknown" never means "inaccessible". |
| **UNAVAILABLE** | A source is not configured or failed (e.g. fares, live bus arrivals without an LTA key). |

## Using the passenger app

- **Live location**: **Use my location** starts one high-accuracy watcher (no cached positions). The map shows the fix, a circle of the reported accuracy in metres, and the time of the fix. Fixes are rated *accurate* (≤ 30 m), *approximate* (≤ 100 m) or *poor* (> 100 m). A poor fix is never used as the starting point automatically; you are asked to confirm it, pick your start on the map, or type it. A typed or map-picked start is never overwritten by GPS. **Stop sharing** stops the watcher, removes the marker, circle and nearby list, clears a start that came only from GPS, and shows "Location not shared".
- **Trips**: each MRT leg shows the line, its official colour, board/alight stations with codes, direction ("towards …"), every intermediate station, stop count and estimated time. Each change says "Change trains at …" with both lines and codes and the next direction. Interchange walking time and lift access are shown as unknown.
- **Walking limits** (My needs): *longest single walk* and *total walking for the trip* are checked separately for every walk in the journey, and each route says why it fits. Routes that do not fit are listed with the reason.
- **Walking guidance**: a step-by-step navigator (large arrow, distance, Previous/Next, optional read-aloud, all directions, return to full route), a 3D map (MapLibre with real building footprints) and a 3D walking guide (React Three Fiber). Without WebGL a 2D guide is shown. Steps only advance automatically with an accurate GPS fix near the turn.
- **Buses**: demo services D1–D3 run on real roads between MRT stations. Tap a bus for ordered stops, simulated arrivals, crowding and a 3D cutaway of priority seats, regular seats, wheelchair bays, doors and ramp, or a 2D seat plan.

## Demonstration scenarios (admin dashboard)

Under **Fleet & simulation** you can apply per-bus scenarios to any bus: crowding, priority seats, wheelchair bays, ramp fault, or clear. There are also network scenarios (lift breakdown, train disruption, footpath obstruction, demand increase). Changes reach the passenger app in about a second over WebSocket, with 5-second polling as a backup. Reports are moderated under **Reports**: Submitted → Under review → Verified/Rejected → Resolved, and every change is kept in an audit trail.

## Tests

```powershell
cd backend;        python -m pytest -q
cd passenger-app;  npm run build; npm run lint
cd admin-dashboard; npm run build; npm run lint
cd passenger-app;  npx playwright install chromium; npx playwright test
```

Playwright starts its own servers on ports 8001 (backend, temporary data directory), 5175 (passenger) and 5176 (admin), so it does not disturb servers running on 8000/5173/5174. Screenshots are written to `validation/screenshots/`.

## Data sources and licences

- MRT station coordinates and `ref` codes: © OpenStreetMap contributors, ODbL 1.0 (<https://www.openstreetmap.org/copyright>); snapshots in `backend/singapore_locations.json` and `backend/data/osm_station_refs.json`.
- MRT network graph (`backend/data/mrt_network.json`): hand-authored station order, codes and official line colours, checked against the OSM refs. Station layouts, platforms and lifts are **not** modelled.
- Walking routes: OSRM foot profile over OpenStreetMap (<https://routing.openstreetmap.de/>).
- 3D buildings and map style: OpenFreeMap vector tiles (<https://openfreemap.org/>), OpenMapTiles schema. Building heights come from OSM `height`/`building:levels`; buildings without them are drawn with an estimated height and labelled.
- Place search: Photon (<https://photon.komoot.io/>).
