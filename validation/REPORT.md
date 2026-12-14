# MOBILINK validation report — 14 Dec 2026

## Commands and results

| Check | Command | Result |
|---|---|---|
| Backend unit/integration tests | `cd backend && python -m pytest -q` | **52 passed** |
| Passenger build | `cd passenger-app && npm run build` | passes (tsc + vite). Warning: 3D chunks > 500 kB, but they are lazy-loaded |
| Passenger lint | `npm run lint` (oxlint) | 0 warnings, 0 errors |
| Admin build | `cd admin-dashboard && npm run build` | passes |
| Admin lint | `npm run lint` | 0 warnings, 0 errors |
| Browser tests | `cd passenger-app && npx playwright test` | Full run (32 tests: 26 desktop + 6 mobile): **30 passed, 2 failed**, in 3.6 min. Both failures were test problems: report-search data left by an earlier run, and a 3D waypoint pointer click hitting defect 1 below. After fixing the tests, both were re-run on desktop and **passed**. The full suite was not re-run end-to-end after that fix. |

The raw Playwright JSON is in `validation/playwright-results.json`. Failure traces, if any, are in `validation/playwright-artifacts/`.

## What the browser tests cover

Desktop project (1366×900, Chromium): every spec. Mobile project (390×844, Pixel 7 profile): the specs tagged `@mobile`.

- **Location**:
  - A 15 m fix shows "Accurate location", the accuracy, the timestamp, an accuracy circle and the dot; the start is filled from GPS; the watcher uses `enableHighAccuracy: true, maximumAge: 0`.
  - A 300 m fix is not used automatically; the confirmation prompt appears; planning is blocked while waiting.
  - Stop/start three times: the marker, circle and nearby list are removed, the badge says "Location not shared", and at most one watcher is active.
  - Late callbacks after stop are ignored.
  - Switching tabs keeps one watcher.
  - A typed start survives GPS and stop sharing; a confirmed GPS start is kept when the device moves.
  - Permission denied shows a message.
  - The start can be picked on the map.
- **Journeys**:
  - Tampines Mall → MacPherson CC (fixture from a real backend + OSM run): walk → DTL Tampines DT32 towards Bukit Panjang → Mattar DT25 with 8 listed stations → walk. Both OSM walk polylines are rendered, step counts match the router, segment focus works.
  - DTL → EWL: "Change trains at Bugis", DT14 → EW12, towards Pasir Ris, official colours (#005EC4, #009645), walking time and lift unknown.
  - Bukit Panjang → Changi Airport: two changes in order (Bugis, Tanah Merah), DT → EW → CG.
  - Every qualifying route explains its walking and change limits.
  - Two live smoke tests run against the real OSM foot router, with no mocks.
- **Navigator**: Next/Previous, disabled at the ends, "View all directions", jump to the last step, manual-progression note without GPS, "Return to full route".
- **3D**:
  - The R3F guide renders a canvas, numbered waypoints, legend and honesty notes; Reset camera, Play, Next step and keyboard activation of a waypoint all work.
  - The MapLibre 3D map renders with zoom and compass controls and an "estimated height" legend.
  - `?webgl=off` shows the 2D guide with no canvas.
  - Reduced motion: transitions are off and the guide still works.
- **Buses**:
  - Six markers move at 10× speed; the detail sheet shows the disclaimer, upcoming stops and 8 ordered stops.
  - The 3D cutaway renders; the seat plan shows 4 priority seats and 2 bays.
  - Admin → passenger: crowding 94%, ramp fault and occupied bays appear in the open passenger detail within 8 s.
- **Admin and reports**:
  - KPIs match `/api/dashboard/analytics`, with the SIMULATION banner, freshness, three trend charts and the Leaflet map.
  - Search and status filter work.
  - Submitted → Under review → Verified → Resolved, with a note and a 3-entry audit trail.
  - An illegal transition returns 409.
  - The passenger report form validates input and stores reports as SUBMITTED.

## Screenshots (`validation/screenshots/`)

Desktop: `home`, `map`, `profile`, `location-accurate`, `location-poor`, `journey-tampines-macpherson`, `journey-dtl-ewl-interchange`, `walk-guide-3d`, `walk-map-3d`, `walk-guide-2d-fallback`, `bus-detail-3d`, `passenger-report`, `admin-overview`, `admin-reports`, `admin-fleet`. Mobile (`*-mobile.png`): home, map, profile, location, journey, 3D guide, bus detail, report.

## Live, static and simulated data

- **Real or static**:
  - MRT network graph (static, hand-authored, codes checked against OSM).
  - OSM walking geometry and turn steps (live call to the public OSRM foot router).
  - Building footprints for the 3D views (OpenFreeMap / OSM).
  - Device geolocation.
- **Estimated**: ride, wait and interchange minutes.
- **Simulated**:
  - Demo buses D1–D3 (positions, ETAs, crowding, seats, bays, ramp).
  - Lift outages, train disruption, footpath obstruction.
  - The planning scenario.
  - Seed reports R-1001 and R-1002.
- **Unknown or unavailable**: fares, interchange walking time, step-free and lift access, kerbs, slopes, surfaces, rest places, live bus arrivals.

## Blocked by external credentials or services

- **OneMap PT routing and fares**: adapter, token renewal and parser are implemented and contract-tested against the official sample response. No `ONEMAP_ACCESS_TOKEN` or `ONEMAP_EMAIL`/`ONEMAP_PASSWORD` is available, so this has not been run live.
- **LTA DataMall live bus arrivals and stops**: adapter implemented and contract-tested. No `LTA_ACCOUNT_KEY` is available.
- **Real bus services**: the Overpass API refused this machine (overpass-api.de reported a ban; mirrors timed out), so real OSM bus relations could not be imported. Demo services use invented numbers (D1–D3) so they cannot be mistaken for real services.

## Known remaining defects and limits

1. **3D waypoints and mouse clicks.** In the R3F walking guide, mouse clicks on the numbered waypoint badges can be hit-tested by the WebGL canvas instead of the badge, so the click does nothing. Keyboard activation and the Previous/Next step buttons work. Close waypoints can also overlap in the overview.
2. **Bundle size.** The 3D chunks are large (MapLibre ~1.1 MB, three.js ~0.9 MB minified). They load only when a 3D view is opened.
3. **Coarse estimates.** Ride times use a flat 2.2 min per stop and are not timetable-based. Interchange time is a flat 6 min allowance.
4. **Rerouting.** Verified reports add warnings but do not reroute walks.
5. **Public demo services.** The OSRM and Photon public services have no availability guarantee. Configure your own for production.
6. **Admin auth.** The admin token is a single shared secret, not per-user accounts. The audit actor is recorded as `admin` or `local-demo-admin`.
7. **Older ports.** The development servers already running on ports 8000/5173/5174 were not restarted, so the 8000 instance still serves the pre-upgrade backend until it is restarted.
8. **Planner can drop a qualifying option.** Options are chosen before their walks are routed. If the chosen option's real walk is much longer than the straight-line estimate, it fails the check, and an alternative that would have qualified is not tried. Example: Bendemeer → Lavender with a 700 m limit shows only the 2-change route; the 1-change route via Bugis is dropped. The fix is to route the next-best candidate when one fails.
