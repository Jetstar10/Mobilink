# MOBILINK Architecture

A modular monolith: a FastAPI backend owns planning, simulation and report state. Two React front ends call the REST API and listen on `/ws` for push updates.

## Backend modules (`backend/`)

| Module | Responsibility |
|---|---|
| `main.py` | API contracts (Pydantic validation), CORS, admin auth (`require_admin`), simulation gating (`require_simulation`), WebSocket broadcast. |
| `config.py` | Data-status vocabulary, `MOBILINK_ENV`, simulation switch, runtime data directory. |
| `engine.py` | `MobilitySimulation` facade: place resolution, provider selection, scenarios, analytics. |
| `mrt_graph.py` | `MRTNetwork`: loads `data/mrt_network.json`, joins coordinates, runs Dijkstra, builds MRT and Transfer legs. |
| `planner.py` | `JourneyPlanner`: candidate generation, whole-journey constraints, ranking, explanations. |
| `routing.py` | `OSMFootRouter`: OSRM foot routing (geometry, distance, turn steps). Unchanged by the upgrade. |
| `providers/onemap.py` | OneMap PT routing adapter (token or email/password, itinerary parser with polyline decoding). |
| `providers/lta.py` | LTA DataMall adapter (Bus Arrival v3, Bus Stops with `$skip` paging). |
| `bus_sim.py` | Demo bus simulation on OSRM-drawn road geometry. |
| `report_store.py` | Durable JSON report store with a moderation lifecycle and audit trail. |
| `geo.py` | Haversine, bearings, projection onto polylines, Google polyline decoding. |

## Journey planning algorithm

1. **Resolve endpoints.** Coordinates, catalogue places, catalogue stations, then MRT-network station names. Unresolved text returns a single `needs-location` result; no coordinates are invented.
2. **Station candidates.** Up to 4 nearest graph stations within 2.5 km of each end (haversine distance).
3. **Rail paths.** Dijkstra over `(station, line)` states:
   - Ride edges cost 2.2 min per stop (ESTIMATED).
   - Transfer edges exist only where one station is served by two lines in the network file, so impossible or fictional changes cannot be generated.
   - Transfers cost 6 min for the *fastest* objective and 1000 for *fewest changes*.
   - The first wait is 4 min.
4. **Walk-only candidate** if the straight-line distance is ≤ 1.5 km.
5. **Selection.** Picks fastest, fewest-changes and least-walking options (plus an alternative when fewer than 2). Only these are sent to the OSM foot router, for access and egress walks. Zero-length walks (trip starts or ends at a station) are dropped.
6. **Whole-journey constraints.** Applied to every route:
   - Longest single walk ≤ `maxContinuousWalk`.
   - Total walking ≤ `maxTotalWalk`.
   - Changes ≤ `transferTolerance`.
   - Fare ≤ `maxCost`, but only when a provider supplies a fare; otherwise the fare is UNAVAILABLE and reported as unchecked.

   Each route gets `qualification[]` sentences. Failures go to `excluded[]` or `rejected[]` with reasons.
7. **Ranking.** score = estimated minutes + (10 if *prefer fewer changes* else 5) × changes + (2 if any mobility need else 1) × walking metres / 80. The lowest-scoring qualifying route is recommended.
8. **Verified reports** within 40 m of a walk, or matching a station name, add warnings to the route. Rerouting around them is not attempted, and the warning says so.
9. **Accessibility** is always `UNKNOWN`; the planner never claims a route is accessible.
10. **OneMap** (`TRANSIT_PROVIDER=onemap`): itineraries are parsed into the same leg schema and evaluated with the same constraints.
    - Production: a missing configuration or a provider error is returned as an error (HTTP 502/503).
    - Development: falls back to the graph with a visible `providerNotice`.

## Bus simulation

- Six demo buses (D1–D3, two per service) move ping-pong along OSRM car-route polylines at 6.5 m/s × speed factor, with stop dwell.
- Each snapshot carries ordered stops with passed flags, upcoming stops with simulated ETAs, crowding (demand-scaled noise), and a seat layout: priority P1–P4, regular R1A–R5D, wheelchair bays W1–W2, front and middle doors, ramp.
- Admin overrides (crowding, priority seats, bays, ramp) are per bus and broadcast on `/ws`.
- History samples are kept every 10 s (30 max) for the dashboard trend charts.

## Reports

States: `SUBMITTED → UNDER_REVIEW | REJECTED`, `UNDER_REVIEW → VERIFIED | REJECTED`, `VERIFIED → RESOLVED`, `REJECTED → UNDER_REVIEW`.

- Illegal moves return HTTP 409.
- Every transition appends `{from, to, actor, at, note}` to `audit[]`.
- Writes are atomic (temp file + replace). A corrupt store is preserved as `*.corrupt.json`, never silently discarded.

## Front ends

**Passenger app**

- `useLiveLocation` uses one watcher. A generation counter discards late callbacks, `maximumAge: 0`, fixes older than 30 s are dropped, and quality thresholds are 30/100 m.
- The origin source (`gps-pending`, `gps-auto`, `gps-confirmed`, `manual-text`, `manual-map`) decides whether GPS may change the start.
- 3D views (`WalkScene3D`, `Map3DView`, `BusCutaway3D`) are lazy-loaded behind an ErrorBoundary. They fall back to SVG or 2D when WebGL is missing (`?webgl=off` forces this) or when loading fails. Reduced motion disables camera tweens and damping.
- Building context comes from OpenFreeMap vector tiles at z14 (`@mapbox/vector-tile`). Buildings without `render_height` are flagged as estimated.

**Admin dashboard**

- Every KPI, chart and table is fed from `/api/dashboard/analytics`, `/api/reports`, `/api/simulation/status` and `/api/transport/buses`.
- Freshness is shown and goes stale after 30 s. An admin token is held in sessionStorage and only requested when the server needs one.

## Real-time

`/ws` broadcasts `simulation-updated` and `reports-updated`. Both apps refetch on each message and also poll (5 s passenger, 10 s admin).
