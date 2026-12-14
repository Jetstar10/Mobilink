CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE users (
  id UUID PRIMARY KEY,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mobility_profiles (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id),
  walking_distance_m INTEGER NOT NULL,
  walking_endurance_min INTEGER,
  standing_tolerance_min INTEGER,
  wheelchair_required BOOLEAN DEFAULT FALSE,
  step_free_required BOOLEAN DEFAULT FALSE,
  prefer_lift BOOLEAN DEFAULT TRUE,
  transfer_tolerance INTEGER,
  fewer_transfers BOOLEAN DEFAULT TRUE,
  rest_opportunities BOOLEAN DEFAULT FALSE,
  max_cost NUMERIC(6,2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE bus_stops (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  location GEOGRAPHY(POINT, 4326),
  step_free_verified BOOLEAN,
  source_classification TEXT NOT NULL
);

CREATE TABLE bus_services (id TEXT PRIMARY KEY, service_number TEXT NOT NULL, route_geometry GEOGRAPHY(LINESTRING, 4326));
CREATE TABLE vehicles (id TEXT PRIMARY KEY, service_id TEXT REFERENCES bus_services(id), vehicle_type TEXT, crowding_percent INTEGER);
CREATE TABLE priority_seats (id TEXT PRIMARY KEY, vehicle_id TEXT REFERENCES vehicles(id), location TEXT NOT NULL);
CREATE TABLE seat_readings (id UUID PRIMARY KEY, seat_id TEXT REFERENCES priority_seats(id), state TEXT CHECK (state IN ('OCCUPIED','UNOCCUPIED','UNKNOWN')), sensor_health INTEGER, confidence NUMERIC(4,3), timestamp TIMESTAMPTZ NOT NULL, source_classification TEXT NOT NULL);
CREATE INDEX seat_readings_seat_time_idx ON seat_readings(seat_id, timestamp DESC);

CREATE TABLE wheelchair_bays (id TEXT PRIMARY KEY, vehicle_id TEXT REFERENCES vehicles(id), state TEXT);
CREATE TABLE bay_readings (id UUID PRIMARY KEY, bay_id TEXT REFERENCES wheelchair_bays(id), state TEXT, timestamp TIMESTAMPTZ NOT NULL, source_classification TEXT NOT NULL);

CREATE TABLE mrt_lines (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE mrt_stations (id TEXT PRIMARY KEY, line_id TEXT REFERENCES mrt_lines(id), name TEXT NOT NULL, location GEOGRAPHY(POINT, 4326));
CREATE TABLE trains (id TEXT PRIMARY KEY, line_id TEXT REFERENCES mrt_lines(id), arrival_at TIMESTAMPTZ, disruption BOOLEAN DEFAULT FALSE);
CREATE TABLE train_carriages (id TEXT PRIMARY KEY, train_id TEXT REFERENCES trains(id), crowding_percent INTEGER);
CREATE TABLE station_facilities (id UUID PRIMARY KEY, station_id TEXT REFERENCES mrt_stations(id), facility_type TEXT, operational BOOLEAN, status_updated_at TIMESTAMPTZ);

CREATE TABLE accessibility_reports (id TEXT PRIMARY KEY, category TEXT NOT NULL, description TEXT, location GEOGRAPHY(POINT, 4326), location_name TEXT, status TEXT NOT NULL, confirmations INTEGER DEFAULT 0, timestamp TIMESTAMPTZ NOT NULL, source_classification TEXT NOT NULL);
CREATE INDEX accessibility_reports_status_idx ON accessibility_reports(status);

CREATE TABLE journey_requests (id UUID PRIMARY KEY, user_id UUID REFERENCES users(id), origin_name TEXT, destination_name TEXT, origin_location GEOGRAPHY(POINT, 4326), destination_location GEOGRAPHY(POINT, 4326), requested_at TIMESTAMPTZ NOT NULL);
CREATE TABLE journey_alternatives (id UUID PRIMARY KEY, request_id UUID REFERENCES journey_requests(id), label TEXT, duration_min INTEGER, walking_m INTEGER, transfers INTEGER, fare NUMERIC(6,2), score NUMERIC(5,2), is_recommended BOOLEAN, source_classification TEXT);
CREATE TABLE active_journeys (id UUID PRIMARY KEY, request_id UUID REFERENCES journey_requests(id), status TEXT, current_leg TEXT, updated_at TIMESTAMPTZ NOT NULL);
CREATE TABLE notifications (id UUID PRIMARY KEY, user_id UUID REFERENCES users(id), type TEXT, message TEXT, read BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL);
CREATE TABLE simulation_scenarios (id UUID PRIMARY KEY, type TEXT NOT NULL, triggered_at TIMESTAMPTZ NOT NULL, payload JSONB);
CREATE TABLE transport_demand (id UUID PRIMARY KEY, location_id TEXT, demand_level TEXT, observed_at TIMESTAMPTZ NOT NULL);
