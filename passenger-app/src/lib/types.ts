export type DataStatus = 'LIVE' | 'STATIC' | 'REPORTED' | 'ESTIMATED' | 'SIMULATED' | 'UNKNOWN' | 'UNAVAILABLE'
export type LatLng = [number, number]

export type MapPlace = { id: string; name: string; type: string; lat: number; lng: number; status: string; source: string; codes?: string }
export type MapPoint = { lat: number; lng: number; name?: string }
export type PlaceSuggestion = { name: string; lat: number; lng: number; category: string; address: string }
export type PlaceField = 'origin' | 'destination'

export type MobilityProfile = {
  walkingDistance: number
  maxTotalWalk: number
  walkingEndurance: number
  standingTolerance: number
  wheelchair: boolean
  stepFree: boolean
  walkingAid: boolean
  balanceSensitive: boolean
  preferLift: boolean
  transferTolerance: number
  fewerTransfers: boolean
  restOpportunities: boolean
  maxCost: number
}

export type WalkingStep = { instruction: string; distance: number; coordinate: LatLng }
export type LineInfo = { id: string; code: string; name: string; shortName: string; colour: string; stationCode?: string }
export type StationRef = { name: string; code: string; interchange?: boolean }

export type JourneyLeg = {
  mode: 'Walk' | 'MRT' | 'Transfer' | 'Bus' | string
  service: string
  from: string
  to: string
  duration: number
  distance: number
  instruction: string
  accessibility: string
  coordinates: LatLng[]
  fromCoordinate: LatLng | null
  toCoordinate: LatLng | null
  steps: WalkingStep[]
  source: string
  dataStatus?: DataStatus
  line?: LineInfo
  board?: StationRef
  alight?: StationRef
  direction?: string
  nextStation?: string
  intermediateStations?: StationRef[]
  stops?: number
  geometryNote?: string
  serviceNote?: string
  station?: { name: string; codes: string }
  fromLine?: LineInfo
  toLine?: LineInfo
  nextDirection?: string
  walkingTime?: number | null
  walkingNote?: string
  stepFree?: string
}

export type JourneyRoute = {
  id: string
  label: string
  duration: number | null
  walking: number
  longestWalk?: number
  transfers: number
  cost: number | null
  fareStatus?: DataStatus
  details: string[]
  qualification?: string[]
  warnings?: string[]
  rejected?: { label: string; reasons: string[] }[]
  source: string
  legs: JourneyLeg[]
  mapAvailable: boolean
  mapMessage: string
  fareType: string
  reliability: string
  walkingSource: string
  accessibilityStatus: string
  recommendationReason?: string
  rankScore?: number
}

export type JourneyPlan = {
  alternatives: JourneyRoute[]
  recommendedId: string
  recommendationReason: string
  excluded: { id: string; label: string; reasons: string[] }[]
  rankingMethod?: string
  constraints?: { maxContinuousWalk: number; maxTotalWalk: number; transferTolerance: number }
  providerNotice?: string
  uncertainty?: string
}

export type SeatState = 'AVAILABLE' | 'OCCUPIED' | 'UNKNOWN'
export type BusSeat = { id: string; kind: string; location: string; state: SeatState; row?: number; column?: string }
export type BusLayout = {
  prioritySeats: BusSeat[]
  regularSeats: BusSeat[]
  wheelchairBays: BusSeat[]
  doors: { id: string; label: string; position: string; state: string }[]
  ramp: { id: string; label: string; state: string }
  disclaimer: string
}
export type BusStopRef = { id: string; name: string; lat: number; lng: number; passed?: boolean; etaMinutes?: number }
export type SimBus = {
  id: string
  service: string
  routeName: string
  type: string
  lat: number
  lng: number
  heading: number
  direction: string
  stops: BusStopRef[]
  upcomingStops: BusStopRef[]
  nextStop: string
  arrival: string
  crowding: number
  crowdLevel: string
  layout: BusLayout
  lastUpdated: string
  dataStatus: DataStatus
  disclaimer: string
  running: boolean
}
export type BusRouteShape = { service: string; name: string; geometry: LatLng[]; stops: BusStopRef[] }
export type BusStop = { id: string; name: string; lat: number; lng: number; services: string[]; dataStatus: DataStatus }
