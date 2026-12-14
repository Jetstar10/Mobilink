# MOBILINK feature status

Status as of 14 Dec 2026. "Verified" means covered by an automated test listed in [validation/REPORT.md](../validation/REPORT.md).

| Feature | Data status | Source | Verified | Notes |
|---|---|---|---|---|
| MRT network graph (NSL, EWL + Changi branch, NEL, CCL incl. Stage 6 + CCL Promenade link, DTL, TEL Stages 1–4) | STATIC | Hand-authored `mrt_network.json`, codes cross-checked with OSM `ref` tags | pytest | Station layouts, platforms, exits and lifts are **not** modelled. LRT is shown on maps but not routed. |
| Line colours, codes, direction, intermediate stations, stop count | STATIC | Network file | pytest + Playwright | |
| Ride time per stop, first wait, interchange allowance | ESTIMATED | Fixed constants (2.2 / 4 / 6 min) | pytest | Not timetable-based. |
| Interchange walking time, step-free interchange | UNKNOWN | — | Playwright | Shown as unknown, never guessed. |
| Walking geometry, distance and turn steps | Real (OSM) | OSRM foot router over OpenStreetMap | pytest + Playwright (live smoke) | Not proof of wheelchair access, kerbs, slopes, surfaces, closures or rest places. |
| Longest-walk / total-walk / changes constraints with explanations | Computed | Planner | pytest + Playwright | Fare limit is reported as unchecked while fares are unavailable. |
| Fares | UNAVAILABLE | Needs OneMap PT routing | pytest | OneMap itineraries carry a fare string, which the adapter parses. |
| OneMap public-transport routing | LIVE when configured | `GET /api/public/routingsvc/route` | Mocked contract tests only | **Blocked**: no `ONEMAP_ACCESS_TOKEN` / credentials in this environment. |
| LTA live bus arrivals | LIVE when configured | DataMall Bus Arrival v3 | Mocked contract tests only | **Blocked**: no `LTA_ACCOUNT_KEY`. Without it the endpoint returns 503 UNAVAILABLE. |
| Demo buses D1–D3: movement, stops, ETAs, crowding | SIMULATED | `bus_sim.py` on real-road OSRM geometry between real MRT station locations | pytest + Playwright | Service numbers are invented demo numbers so they cannot be mistaken for real SBS/SMRT services. Real OSM bus relations could not be fetched (Overpass blocked this machine). |
| Seat / bay / ramp occupancy and 3D bus cutaway | SIMULATED | `bus_sim.py` layout | pytest + Playwright | Labelled "not live seat or bay occupancy" everywhere. |
| Lift status, train disruption, footpath obstruction scenarios | SIMULATED | Admin scenarios | pytest | |
| Passenger reports with moderation and audit trail | REPORTED | JSON store in `MOBILINK_DATA_DIR` | pytest + Playwright | Only VERIFIED reports affect trip warnings. Demo seed reports are labelled SIMULATED. |
| Live location: accuracy, quality, confirmation, stop sharing | Device | Browser Geolocation API | Playwright | Accuracy is reported by the device; MOBILINK never "improves" coordinates. |
| Step-by-step walking navigator | Computed from OSM steps | — | Playwright | Auto-advance only with an accurate fix within 20 m of the turn. |
| 3D map (MapLibre) | Real footprints | OpenFreeMap vector tiles (OSM) | Playwright | Heights from OSM where tagged; otherwise estimated and labelled. |
| 3D walking guide (R3F) | Real route + footprints; trees illustrative | OSM / OpenFreeMap | Playwright | No ramps, benches, crossings or lifts drawn. Pointer clicks on 3D waypoint numbers are unreliable (keyboard works); see REPORT. |
| WebGL / reduced-motion fallbacks | — | — | Playwright | |
| Admin KPIs, trends, fleet, map | SIMULATED / REPORTED | Analytics API | Playwright | No hard-coded KPI values remain. |
| Coverage planning scenario | SIMULATED | Assumed values | — | Explicitly labelled as illustrative. |
