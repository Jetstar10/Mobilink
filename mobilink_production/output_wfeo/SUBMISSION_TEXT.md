# MOBILINK — inclusive public-transport companion (WFEO Hackathon 2027)

**The challenge.** Older adults and people who use wheelchairs or walking aids often avoid public transport. The reason is not the trains themselves but uncertainty: how far they will really walk, where and how to change lines, whether a bus has space for them, and whether the app can be trusted.

**Our solution.** MOBILINK is a public-transport companion for Singapore that plans each journey around the traveller's own limits.

- **Limits that fit the person.** Travellers set a *longest walk without a break*, a *total walk for the trip* and a maximum number of train changes. Every walk in the journey is checked against these, and each route explains why it fits.
- **Real routes, explained plainly.** Routes use the real MRT network, searched with a shortest-path algorithm, and walking paths along OpenStreetMap footpaths. Each train leg shows the line colour, station codes, direction and every stop. Changes read "Change trains at Bugis, DT14 → EW12, towards Pasir Ris."
- **Guidance for walking.** A large step-by-step walking guide, a 3D map built from real buildings, and a 3D walking guide.
- **Location you can trust.** Location sharing shows its accuracy and asks before using a poor fix. Stopping sharing clears everything derived from your position.
- **Bus accessibility.** Demo buses show crowding and a 3D view of priority seats, wheelchair bays and the ramp. Operator updates reach passengers in about a second.
- **Community reports.** Reports are moderated with an audit trail. Only verified reports change trip advice.

**Honest by design.** Every value is labelled LIVE, STATIC, ESTIMATED, REPORTED, SIMULATED or UNKNOWN. Unknown accessibility is never presented as accessible. Bus occupancy in this prototype is simulated. Live OneMap routing and LTA DataMall bus arrivals are integrated and tested, and switch on once credentials are supplied.

**Impact.** MOBILINK supports SDG 11.2: accessible transport for all, with attention to older persons and people with disabilities. Next steps are co-design with older and disabled travellers, verified accessibility data, and live operator feeds.

**Built with:** FastAPI (Python), React with Leaflet, MapLibre and Three.js, and OpenStreetMap data. 52 backend tests and 32 browser tests pass.
