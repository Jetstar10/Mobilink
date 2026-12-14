import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { Circle, CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './App.css'
import busInterior from '../../shared/illustrations/accessible-bus-interior.svg'
import stationLift from '../../shared/illustrations/accessible-station-lift.svg'
import elderlyCouple from '../../shared/illustrations/elderly-couple.svg'
import hdbNeighbourhood from '../../shared/illustrations/hdb-neighbourhood.svg'
import mrtTrain from '../../shared/illustrations/mrt-train.svg'
import parkBench from '../../shared/illustrations/park-bench.svg'
import shelteredBusStop from '../../shared/illustrations/sheltered-bus-stop.svg'
import shelteredCrossing from '../../shared/illustrations/sheltered-crossing.svg'
import shoppingMall from '../../shared/illustrations/shopping-mall.svg'
import singaporeBus from '../../shared/illustrations/singapore-bus.svg'
import transportNeighbourhood from '../../shared/illustrations/transport-neighbourhood.svg'
import wheelchairTraveller from '../../shared/illustrations/wheelchair-traveller.svg'
import { locationMessage, QUALITY_LABEL, useLiveLocation, type LiveFix } from './hooks/useLiveLocation'
import { distanceMetres, formatDistance } from './lib/geo'
import type { BusRouteShape, BusStop, JourneyPlan, JourneyRoute, LatLng, MapPlace, MapPoint, MobilityProfile, PlaceField, PlaceSuggestion, SimBus } from './lib/types'
import { BusDetail } from './components/BusDetail'
import { LineBadge, SourceBadge } from './components/common'
import { RouteDetail } from './components/RouteDetail'
import { SINGAPORE } from './lib/mapStyle'

const API = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/+$/, '')
const PHOTON_SEARCH_API = (import.meta.env.VITE_PHOTON_SEARCH_API || 'https://photon.komoot.io/api').replace(/\/+$/, '')
const POLL_MS = 5000

type Tab = 'Home' | 'Journey' | 'Map' | 'Reports' | 'Profile'
type OriginSource = 'default' | 'none' | 'gps-pending' | 'gps-auto' | 'gps-confirmed' | 'manual-text' | 'manual-map'
type PhotonFeature = {
  geometry?: { coordinates?: [number, number] }
  properties?: { name?: string; street?: string; district?: string; suburb?: string; city?: string; postcode?: string; osm_key?: string; osm_value?: string; type?: string; countrycode?: string }
}
type MrtStatus = { line: string; lineCode: string; colour: string; station: string; arrival: string; lift: string; crowding: string }
type Report = { id: string; category: string; description: string; location: string; status: string; confirmations: number; dataStatus: string; timestamp: string }

const mapFilters = ['All places', 'Transport', 'Lifts', 'Access issues']
const DEFAULT_CATEGORIES = ['Broken lift', 'Blocked footpath', 'Damaged ramp', 'Inaccessible crossing', 'Missing kerb ramp', 'Uneven surface', 'No shelter', 'Other']
const GPS_ORIGIN_MOVE_M = 25

function journeyPointValue(label: string, point: LatLng | null) {
  if (!point || /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/.test(label.trim())) return label
  return `${label} (${point[0].toFixed(6)}, ${point[1].toFixed(6)})`
}

function timeLabel(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function MapClickHandler({ enabled, onPick }: { enabled: boolean; onPick: (point: MapPoint) => void }) {
  useMapEvents({ click(event) { if (enabled) onPick({ lat: event.latlng.lat, lng: event.latlng.lng }) } })
  return null
}

function FlyTo({ target }: { target: { point: LatLng; zoom: number; key: string } | null }) {
  const map = useMap()
  const key = target?.key
  useEffect(() => {
    if (target) map.flyTo(target.point, target.zoom, { duration: 0.8 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key])
  return null
}

/** Keeps the map centred on the live position until the user pans the map. */
function FollowUser({ fix, follow, onUserPan }: { fix: LiveFix | null; follow: boolean; onUserPan: () => void }) {
  const map = useMap()
  useMapEvents({ dragstart: onUserPan })
  const lat = fix?.lat
  const lng = fix?.lng
  useEffect(() => {
    if (follow && lat !== undefined && lng !== undefined) map.flyTo([lat, lng], Math.max(map.getZoom(), 16), { duration: 0.6 })
  }, [follow, lat, lng, map])
  return null
}

function busIcon(bus: SimBus, selected: boolean) {
  return L.divIcon({
    className: 'bus-marker-icon',
    iconSize: [46, 46],
    iconAnchor: [23, 23],
    html: `<span class="bus-marker${selected ? ' selected' : ''} crowd-${bus.crowdLevel.toLowerCase()}"><i style="transform:rotate(${bus.heading}deg)"></i><b>${bus.service}</b></span>`,
  })
}

const startIcon = L.divIcon({ className: 'start-marker-icon', iconSize: [64, 34], iconAnchor: [32, 34], html: '<span class="start-marker">Start</span>' })

function App() {
  const [tab, setTab] = useState<Tab>('Home')
  const [buses, setBuses] = useState<SimBus[]>([])
  const [busRoutes, setBusRoutes] = useState<BusRouteShape[]>([])
  const [busStops, setBusStops] = useState<BusStop[]>([])
  const [busesUnavailable, setBusesUnavailable] = useState('')
  const [mrt, setMrt] = useState<MrtStatus[]>([])
  const [mapLocations, setMapLocations] = useState<MapPlace[]>([])
  const [railStations, setRailStations] = useState<MapPlace[]>([])
  const [reports, setReports] = useState<Report[]>([])
  const [categories, setCategories] = useState<string[]>(DEFAULT_CATEGORIES)
  const [plan, setPlan] = useState<JourneyPlan | null>(null)
  const [expandedRouteId, setExpandedRouteId] = useState<string | null>(null)
  const [origin, setOrigin] = useState('Jurong East')
  const [destination, setDestination] = useState('Bugis')
  const [originCoordinates, setOriginCoordinates] = useState<LatLng | null>(null)
  const [destinationCoordinates, setDestinationCoordinates] = useState<LatLng | null>(null)
  const [originSource, setOriginSourceState] = useState<OriginSource>('default')
  const [activePlaceField, setActivePlaceField] = useState<PlaceField | null>(null)
  const [placeSuggestions, setPlaceSuggestions] = useState<PlaceSuggestion[]>([])
  const [suggestionStatus, setSuggestionStatus] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle')
  const [filter, setFilter] = useState('All places')
  const [search, setSearch] = useState('')
  const [pickTarget, setPickTarget] = useState<PlaceField | null>(null)
  const [pickedPoint, setPickedPoint] = useState<MapPoint | null>(null)
  const [selectedPlace, setSelectedPlace] = useState<MapPlace | null>(null)
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null)
  const [followUser, setFollowUser] = useState(false)
  const [poorFix, setPoorFix] = useState<LiveFix | null>(null)
  const [notice, setNotice] = useState('')
  const [connection, setConnection] = useState<'ok' | 'error' | 'loading'>('loading')
  const [lastRefresh, setLastRefresh] = useState<number | null>(null)
  const [isPlanning, setIsPlanning] = useState(false)
  const [reportErrors, setReportErrors] = useState('')
  const [attachLocation, setAttachLocation] = useState(false)
  const originSourceRef = useRef<OriginSource>('default')
  const originCoordinatesRef = useRef<LatLng | null>(null)
  const railStationsRef = useRef<MapPlace[]>([])
  const placeSearchTimer = useRef<number | null>(null)
  const placeSearchController = useRef<AbortController | null>(null)
  const hasRouteResults = useRef(false)
  const [profile, setProfile] = useState<MobilityProfile>({ walkingDistance: 500, maxTotalWalk: 1000, walkingEndurance: 15, standingTolerance: 10, wheelchair: false, stepFree: true, walkingAid: false, balanceSensitive: false, preferLift: true, transferTolerance: 2, fewerTransfers: true, restOpportunities: true, maxCost: 5 })

  const setOriginSource = useCallback((source: OriginSource) => {
    originSourceRef.current = source
    setOriginSourceState(source)
  }, [])
  const setOriginPoint = useCallback((coordinates: LatLng | null) => {
    originCoordinatesRef.current = coordinates
    setOriginCoordinates(coordinates)
  }, [])

  const invalidateJourneyResults = useCallback(() => {
    if (!hasRouteResults.current) return
    hasRouteResults.current = false
    setPlan(null)
    setExpandedRouteId(null)
    setNotice('Your starting point or destination changed. Compare route options again.')
  }, [])

  const handleFix = useCallback((fix: LiveFix) => {
    const source = originSourceRef.current
    if (source !== 'gps-pending' && source !== 'gps-auto') return
    if (fix.quality === 'poor') {
      setPoorFix(fix)
      return
    }
    setPoorFix(null)
    const point: LatLng = [fix.lat, fix.lng]
    const previous = originCoordinatesRef.current
    if (source === 'gps-pending' || !previous || distanceMetres(previous, point) > GPS_ORIGIN_MOVE_M) {
      invalidateJourneyResults()
      setOrigin('My location')
      setOriginPoint(point)
      setOriginSource('gps-auto')
    }
  }, [invalidateJourneyResults, setOriginPoint, setOriginSource])

  const location = useLiveLocation(handleFix)
  const fix = location.fix

  const refresh = useCallback(async () => {
    const [busRes, mrtRes, mapRes, reportRes, stopRes] = await Promise.allSettled([
      fetch(`${API}/api/transport/buses`), fetch(`${API}/api/transport/mrt`), fetch(`${API}/api/map`), fetch(`${API}/api/reports`), fetch(`${API}/api/transport/stops`),
    ])
    let reachable = false
    if (busRes.status === 'fulfilled') {
      reachable = true
      if (busRes.value.ok) {
        const data = await busRes.value.json()
        setBuses(data.buses || [])
        setBusRoutes(data.routes || [])
        setBusesUnavailable('')
      } else {
        setBuses([])
        setBusesUnavailable('Bus information is unavailable: live bus data is not configured for this service.')
      }
    }
    if (mrtRes.status === 'fulfilled' && mrtRes.value.ok) setMrt((await mrtRes.value.json()).lines || [])
    if (stopRes.status === 'fulfilled' && stopRes.value.ok) setBusStops((await stopRes.value.json()).stops || [])
    if (mapRes.status === 'fulfilled' && mapRes.value.ok) {
      const mapData = await mapRes.value.json()
      setMapLocations(mapData.locations || [])
      railStationsRef.current = mapData.stations || []
      setRailStations(mapData.stations || [])
    }
    if (reportRes.status === 'fulfilled' && reportRes.value.ok) {
      const data = await reportRes.value.json()
      setReports(data.reports || [])
      if (data.categories?.length) setCategories(data.categories)
    }
    setConnection(reachable ? 'ok' : 'error')
    if (reachable) setLastRefresh(Date.now())
  }, [])

  useEffect(() => {
    let socket: WebSocket | null = null
    let retry: number | null = null
    let closed = false
    const connect = () => {
      try {
        socket = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`)
        socket.onmessage = () => { void refresh() }
        socket.onclose = () => { if (!closed) retry = window.setTimeout(connect, 5000) }
      } catch { /* polling continues */ }
    }
    const first = window.setTimeout(() => { void refresh() }, 0)
    const timer = window.setInterval(() => { void refresh() }, POLL_MS)
    connect()
    return () => {
      closed = true
      window.clearTimeout(first)
      window.clearInterval(timer)
      if (retry) window.clearTimeout(retry)
      socket?.close()
      if (placeSearchTimer.current !== null) window.clearTimeout(placeSearchTimer.current)
      placeSearchController.current?.abort()
    }
  }, [refresh])

  // ------------------------------------------------------------ location
  function startSharing() {
    if (['default', 'none'].includes(originSourceRef.current)) {
      // The demo default start must never stand in for a position we have not received yet.
      invalidateJourneyResults()
      setOrigin('')
      setOriginPoint(null)
      setOriginSource('gps-pending')
    }
    setFollowUser(true)
    setSelectedPlace(null)
    setPickedPoint(null)
    location.start()
  }

  function stopSharing() {
    location.stop()
    setFollowUser(false)
    setPoorFix(null)
    if (originSourceRef.current === 'gps-auto' || originSourceRef.current === 'gps-pending') {
      invalidateJourneyResults()
      setOrigin('')
      setOriginPoint(null)
      setOriginSource('none')
    }
  }

  function confirmFixAsStart(target: LiveFix) {
    invalidateJourneyResults()
    setOrigin(target.quality === 'poor' ? 'My approximate location' : 'My location')
    setOriginPoint([target.lat, target.lng])
    setOriginSource('gps-confirmed')
    setPoorFix(null)
    setNotice(target.quality === 'poor'
      ? `Start set to your approximate location (accurate to about ${Math.round(target.accuracy)} m). Drag the Start marker on the map if it is in the wrong place.`
      : 'Your current location is now your starting point. It will not change automatically.')
  }

  // --------------------------------------------------------- place search
  function cancelPlaceSearch() {
    if (placeSearchTimer.current !== null) window.clearTimeout(placeSearchTimer.current)
    placeSearchTimer.current = null
    placeSearchController.current?.abort()
    placeSearchController.current = null
  }

  function localStationSuggestions(query: string) {
    const normalized = query.trim().toLowerCase()
    if (normalized.length < 2) return []
    return railStationsRef.current
      .filter(station => `${station.name} ${station.type}`.toLowerCase().includes(normalized))
      .map(station => ({ name: station.name, lat: station.lat, lng: station.lng, category: `${station.type} station${station.codes ? ` · ${station.codes}` : ''}`, address: '' }))
  }

  function schedulePlaceSearch(value: string) {
    cancelPlaceSearch()
    const query = value.trim()
    if (query.length < 2) return
    placeSearchTimer.current = window.setTimeout(async () => {
      placeSearchTimer.current = null
      const controller = new AbortController()
      placeSearchController.current = controller
      try {
        const params = new URLSearchParams({ q: query, limit: '8', lang: 'en', lat: String(SINGAPORE[0]), lon: String(SINGAPORE[1]), bbox: '103.6,1.15,104.1,1.48' })
        const response = await fetch(`${PHOTON_SEARCH_API}/?${params.toString()}`, { signal: controller.signal })
        if (!response.ok) throw new Error('Place search is unavailable.')
        const data = await response.json() as { features?: PhotonFeature[] }
        const seen = new Set<string>()
        const suggestions = (Array.isArray(data.features) ? data.features : []).flatMap(feature => {
          const properties = feature.properties
          const coordinates = feature.geometry?.coordinates
          if (!properties?.name || !coordinates || coordinates.length < 2) return []
          if (properties.countrycode && properties.countrycode.toLowerCase() !== 'sg') return []
          if (properties.osm_key?.toLowerCase() === 'highway' || properties.type?.toLowerCase() === 'street') return []
          const [lng, lat] = coordinates
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 1.15 || lat > 1.48 || lng < 103.6 || lng > 104.1) return []
          const category = properties.osm_value || properties.type || 'Place'
          const address = [properties.street, properties.district || properties.suburb || properties.city, properties.postcode].filter(Boolean).join(', ')
          const key = `${properties.name.toLowerCase()}-${category.toLowerCase()}-${address.toLowerCase()}`
          if (seen.has(key)) return []
          seen.add(key)
          return [{ name: properties.name, lat, lng, category: category.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase()), address }]
        })
        for (const station of localStationSuggestions(query)) {
          const key = `${station.name.toLowerCase()}-${station.category.toLowerCase()}`
          if (!seen.has(key)) { seen.add(key); suggestions.push(station) }
        }
        if (controller.signal.aborted) return
        setPlaceSuggestions(suggestions)
        setSuggestionStatus(suggestions.length ? 'ready' : 'empty')
      } catch {
        if (!controller.signal.aborted) setSuggestionStatus('error')
      } finally {
        if (placeSearchController.current === controller) placeSearchController.current = null
      }
    }, 350)
  }

  function closePlaceSuggestions() {
    cancelPlaceSearch()
    setActivePlaceField(null)
    setPlaceSuggestions([])
    setSuggestionStatus('idle')
  }

  function choosePlaceSuggestion(field: PlaceField, place: PlaceSuggestion) {
    cancelPlaceSearch()
    invalidateJourneyResults()
    const coordinates: LatLng = [place.lat, place.lng]
    if (field === 'origin') {
      setOrigin(place.name)
      setOriginPoint(coordinates)
      setOriginSource('manual-text')
      setPoorFix(null)
    } else {
      setDestination(place.name)
      setDestinationCoordinates(coordinates)
    }
    setActivePlaceField(null)
    setPlaceSuggestions([])
    setSuggestionStatus('idle')
  }

  function focusPlaceField(field: PlaceField) {
    const query = field === 'origin' ? origin : destination
    setActivePlaceField(field)
    setPlaceSuggestions(localStationSuggestions(query))
    setSuggestionStatus(query.trim().length >= 2 ? 'loading' : 'idle')
    schedulePlaceSearch(query)
  }

  function editPlaceField(field: PlaceField, value: string) {
    invalidateJourneyResults()
    setPlaceSuggestions(localStationSuggestions(value))
    setSuggestionStatus(value.trim().length >= 2 ? 'loading' : 'idle')
    schedulePlaceSearch(value)
    if (field === 'origin') {
      setOrigin(value)
      setOriginPoint(null)
      setOriginSource('manual-text')
      setPoorFix(null)
    } else {
      setDestination(value)
      setDestinationCoordinates(null)
    }
  }

  function renderPlaceSuggestions(field: PlaceField) {
    if (activePlaceField !== field) return null
    const query = field === 'origin' ? origin.trim() : destination.trim()
    return (
      <div id={`${field}-place-suggestions`} className="place-suggestions" role="listbox" aria-label="Singapore place suggestions">
        {suggestionStatus === 'loading' && <p role="status">Searching Singapore places…</p>}
        {suggestionStatus === 'error' && <p role="status">Place search is temporarily unavailable. You can still enter a station or choose a point on the map.</p>}
        {suggestionStatus === 'empty' && <p role="status">No Singapore places found. Try another name or choose a point on the map.</p>}
        {suggestionStatus === 'idle' && query.length < 2 && <p>Type at least 2 letters to search malls, shops, restaurants and more.</p>}
        {placeSuggestions.map(place => (
          <button type="button" role="option" aria-label={[place.name, place.category, place.address].filter(Boolean).join(', ')} aria-selected={false} key={`${place.name}-${place.lat}-${place.lng}`} onMouseDown={event => event.preventDefault()} onClick={() => choosePlaceSuggestion(field, place)}>
            <strong>{place.name}</strong>
            <small>{place.category}{place.address && <> · {place.address}</>}</small>
          </button>
        ))}
      </div>
    )
  }

  // ---------------------------------------------------------- map picking
  function startPicking(target: PlaceField) {
    setPickedPoint(null)
    setSelectedPlace(null)
    closePlaceSuggestions()
    setPickTarget(target)
    setFollowUser(false)
    setTab('Map')
  }

  function usePickedPoint() {
    if (!pickedPoint || !pickTarget) return
    invalidateJourneyResults()
    const label = pickedPoint.name || `${pickedPoint.lat.toFixed(5)}, ${pickedPoint.lng.toFixed(5)}`
    if (pickTarget === 'origin') {
      setOrigin(pickedPoint.name || 'Start point on map')
      setOriginPoint([pickedPoint.lat, pickedPoint.lng])
      setOriginSource('manual-map')
      setPoorFix(null)
    } else {
      setDestination(label)
      setDestinationCoordinates([pickedPoint.lat, pickedPoint.lng])
    }
    closePlaceSuggestions()
    setPickTarget(null)
    setPickedPoint(null)
    setTab('Journey')
  }

  function moveStartMarker(point: LatLng) {
    invalidateJourneyResults()
    setOrigin('Start point on map')
    setOriginPoint(point)
    setOriginSource('manual-map')
    setPoorFix(null)
    setNotice('Starting point moved. Live location will no longer change your starting point.')
  }

  // ------------------------------------------------------------- planning
  async function planJourney() {
    if (originSourceRef.current === 'gps-pending') {
      setNotice('Still waiting for your location. Type a starting point or pick it on the map if you do not want to wait.')
      return
    }
    setIsPlanning(true)
    closePlaceSuggestions()
    hasRouteResults.current = false
    setPlan(null)
    setExpandedRouteId(null)
    setNotice('')
    try {
      const body = {
        origin: journeyPointValue(origin || 'Starting point', originCoordinates),
        destination: journeyPointValue(destination, destinationCoordinates),
        departureTime: 'Now',
        profile: { ...profile, maxContinuousWalk: profile.walkingDistance },
      }
      const res = await fetch(`${API}/api/journey/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json() as JourneyPlan & { detail?: unknown }
      if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Journey planning failed. Please try again.')
      setPlan(data)
      hasRouteResults.current = data.alternatives.length > 0
      setExpandedRouteId(data.recommendedId && data.alternatives.some(route => route.mapAvailable && route.id === data.recommendedId) ? data.recommendedId : null)
    } catch (error) {
      setPlan(null)
      hasRouteResults.current = false
      setNotice(error instanceof Error && error.message !== 'Failed to fetch' ? error.message : 'Journey planning is unavailable. Check your connection and try again.')
    } finally {
      setIsPlanning(false)
    }
  }

  async function submitReport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reportForm = event.currentTarget
    const form = new FormData(reportForm)
    setReportErrors('')
    try {
      const payload: Record<string, unknown> = { category: form.get('category'), description: form.get('description'), location: form.get('location') }
      if (attachLocation && fix) Object.assign(payload, { lat: fix.lat, lng: fix.lng })
      const response = await fetch(`${API}/api/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      if (response.status === 422) {
        const data = await response.json() as { detail?: { loc?: string[]; msg?: string }[] }
        setReportErrors((data.detail || []).map(item => `${item.loc?.[item.loc.length - 1] || 'Field'}: ${item.msg}`).join(' · ') || 'Please check the form.')
        return
      }
      if (!response.ok) throw new Error()
      reportForm.reset()
      setAttachLocation(false)
      setNotice('Thank you. Your report is saved and will be marked unverified until a reviewer checks it.')
      await refresh()
    } catch {
      setNotice('Your report could not be submitted. Please try again.')
    }
  }

  // ---------------------------------------------------------- derived data
  const allMapPlaces = useMemo<MapPlace[]>(() => [
    ...mapLocations,
    ...railStations.filter(station => !mapLocations.some(place => place.type === station.type && place.name.trim().toLowerCase() === station.name.trim().toLowerCase())),
  ], [mapLocations, railStations])

  const filteredPlaces = useMemo(() => allMapPlaces.filter(place => {
    const matchesText = `${place.name} ${place.type} ${place.status} ${place.codes || ''}`.toLowerCase().includes(search.toLowerCase())
    const matchesFilter = filter === 'All places'
      || (filter === 'Transport' && ['MRT', 'LRT', 'Bus stop', 'Bus'].includes(place.type))
      || (filter === 'Lifts' && place.type === 'Lift')
      || (filter === 'Access issues' && (place.type === 'Hazard' || place.status.toLowerCase().includes('unavailable')))
    return matchesText && matchesFilter
  }), [allMapPlaces, filter, search])
  const showBuses = filter === 'All places' || filter === 'Transport'
  const visibleBuses = useMemo(() => buses.filter(bus => `bus ${bus.service} ${bus.routeName}`.toLowerCase().includes(search.toLowerCase())), [buses, search])

  const flyTarget = useMemo(() => {
    if (selectedPlace) return { point: [selectedPlace.lat, selectedPlace.lng] as LatLng, zoom: 16, key: `place-${selectedPlace.id}` }
    if (pickedPoint) return { point: [pickedPoint.lat, pickedPoint.lng] as LatLng, zoom: 16, key: `pick-${pickedPoint.lat}-${pickedPoint.lng}` }
    return null
  }, [selectedPlace, pickedPoint])

  const nearestPlaces = useMemo(() => {
    if (!fix) return []
    return allMapPlaces.map(place => ({ place, distance: Math.round(distanceMetres([fix.lat, fix.lng], [place.lat, place.lng])) }))
      .sort((a, b) => a.distance - b.distance).slice(0, 3)
  }, [fix, allMapPlaces])

  const selectedBus = buses.find(bus => bus.id === selectedBusId) || null
  const availablePrioritySeats = buses.reduce((total, bus) => total + bus.layout.prioritySeats.filter(seat => seat.state === 'AVAILABLE').length, 0)
  const liftOutages = mrt.filter(line => line.lift !== 'Operational')
  const accessPoints = mapLocations.filter(place => place.type !== 'Hazard').length + busStops.length
  const sharing = location.active
  const locationBadge = location.status === 'tracking' ? 'Live location on' : sharing ? 'Finding your location…' : 'Location not shared'

  const navItems: { tab: Tab; icon: string; label: string }[] = [
    { tab: 'Home', icon: '⌂', label: 'Home' },
    { tab: 'Journey', icon: '↗', label: 'Plan trip' },
    { tab: 'Map', icon: '⌖', label: 'Map' },
    { tab: 'Reports', icon: '!', label: 'Report issue' },
    { tab: 'Profile', icon: '♙', label: 'My needs' },
  ]

  const originNote = (() => {
    if (originSource === 'gps-pending') return 'Waiting for your location…'
    if (originSource === 'gps-auto' && fix) return `From live location · accurate to about ${Math.round(fix.accuracy)} m · updated ${timeLabel(fix.timestamp)}`
    if (originSource === 'gps-auto') return 'From your last live location'
    if (originSource === 'gps-confirmed') return 'Your confirmed location. Live location will not change it.'
    if (originSource === 'manual-map') return 'Chosen on the map. Drag the Start marker on the Map page to adjust.'
    if (originSource === 'none') return 'Location not shared. Type a starting point or pick one on the map.'
    return ''
  })()

  function renderRouteCard(route: JourneyRoute) {
    const isRecommended = plan?.recommendedId === route.id && route.mapAvailable
    const isExpanded = expandedRouteId === route.id
    const mrtLegs = route.legs.filter(leg => leg.mode === 'MRT' && leg.line)
    return <article className={isRecommended ? 'route-card recommended' : 'route-card'} key={route.id}>
      {isRecommended && <span className="recommended-label">RECOMMENDED · {route.recommendationReason}</span>}
      <div className="route-title"><h3>{route.label}</h3><strong>{route.duration ? `about ${route.duration} min` : 'No match'}</strong></div>
      {route.mapAvailable && <>
        <div className="route-line-strip" aria-label="Train lines used">
          {route.walking > 0 && <span className="route-walk-chip">🚶 {formatDistance(route.walking)}</span>}
          {mrtLegs.map((leg, index) => <span key={`${leg.line!.id}-${index}`} className="route-line-step">{index > 0 && <i aria-hidden="true">›</i>}<LineBadge code={leg.line!.code} colour={leg.line!.colour} /> {leg.board?.name} → {leg.alight?.name}</span>)}
        </div>
        <div className="route-stats">
          <span>{route.transfers === 0 ? 'No train changes' : `${route.transfers} train change${route.transfers > 1 ? 's' : ''}`}</span>
          <span>Total walking {formatDistance(route.walking)}</span>
          <span>Longest walk {formatDistance(route.longestWalk ?? route.walking)}</span>
          <span>{route.cost === null ? 'Fare not available' : `$${route.cost.toFixed(2)} est.`}</span>
        </div>
      </>}
      {route.warnings && route.warnings.length > 0 && <ul className="route-warnings">{route.warnings.map(warning => <li key={warning}>⚠ {warning}</li>)}</ul>}
      {route.qualification && route.qualification.length > 0 && <details className="route-why" open={isRecommended}>
        <summary>Why this route fits your needs</summary>
        <ul>{route.qualification.map(line => <li key={line}>✓ {line}</li>)}</ul>
      </details>}
      <ul className="route-details">{route.details.map(detail => <li key={detail}>{detail}</li>)}</ul>
      {route.rejected && route.rejected.length > 0 && <div className="route-rejected"><strong>Options checked but not suitable:</strong><ul>{route.rejected.map(item => <li key={item.label}>{item.label}: {item.reasons.join(' ')}</li>)}</ul></div>}
      <div className="route-estimate-note"><span>{route.reliability}</span><span>{route.fareType}</span></div>
      {route.mapAvailable
        ? <button className="route-expand" aria-expanded={isExpanded} onClick={() => setExpandedRouteId(isExpanded ? null : route.id)}>{isExpanded ? 'Hide route details' : 'View map, train changes and walking directions'}<span>{isExpanded ? '−' : '+'}</span></button>
        : route.id === 'needs-location' && <button className="route-expand" onClick={() => startPicking(route.label.includes('starting') ? 'origin' : 'destination')}>Choose on the map<span>⌖</span></button>}
      {isExpanded && route.mapAvailable && <RouteDetail route={route} profile={profile} fix={fix} />}
      <div className="source"><SourceBadge status="STATIC" label="MRT network graph" /> <SourceBadge status="ESTIMATED" label="Times estimated" /> <SourceBadge status="UNKNOWN" label="Access unverified" /></div>
    </article>
  }

  return (
    <div className="passenger-shell">
      <header className="topbar">
        <button className="brand" onClick={() => setTab('Home')} aria-label="MOBILINK home"><span className="brand-mark">M</span><span className="brand-copy"><strong>MOBILINK</strong><small>Travel with confidence</small></span></button>
        <button className="help-button" onClick={() => setNotice('Choose Plan trip to compare routes. Use My needs to set how far you can walk. Your location stays on this device and is only sent when you plan a trip.')}>Need help?</button>
      </header>

      <main>
        {connection === 'error' && <div className="notice-banner error" role="alert"><span>MOBILINK's service cannot be reached right now. Information may be out of date. It will retry automatically.</span></div>}
        {notice && <div className="notice-banner" role="status"><span>{notice}</span><button aria-label="Dismiss message" onClick={() => setNotice('')}>×</button></div>}

        {tab === 'Home' && <>
          <section className="welcome"><div><p className="eyebrow">YOUR TRAVEL, MADE EASIER</p><h1>Where would you like to go?</h1><p className="welcome-help">Choose a destination. We'll help find a route that suits you.</p></div><div className="hero-art"><img className="hero-illustration" src={transportNeighbourhood} alt="Isometric Singapore transport neighbourhood with a bus, train and sheltered paths" /></div></section>
          <button className="destination-card" onClick={() => setTab('Journey')}><span className="destination-icon">⌖</span><span className="destination-copy"><small>PLAN A TRIP</small><strong>From {origin || 'your starting point'} to {destination || 'your destination'}</strong></span><b>Plan trip&nbsp; ›</b></button>
          <section className="metric-grid" aria-label="Transport at a glance">
            <article className="metric-widget metric-routes"><span className="metric-icon">⇄</span><span className="metric-label">DEMO BUSES RUNNING</span><strong>{buses.length}</strong><small>simulated services D1–D3</small><span className="metric-foot"><i /> Simulation</span></article>
            <article className="metric-widget metric-seats"><span className="metric-icon">◉</span><span className="metric-label">PRIORITY SEATS</span><strong>{availablePrioritySeats}</strong><small>free on demo buses</small><span className="metric-foot"><i /> Simulated, not live</span></article>
            <article className="metric-widget metric-access"><span className="metric-icon">↕</span><span className="metric-label">STOPS & LIFTS</span><strong>{accessPoints}</strong><small>on the map</small><span className="metric-foot"><i /> Simulated places</span></article>
            <article className="metric-widget metric-alerts"><span className="metric-icon">!</span><span className="metric-label">ACCESS REPORTS</span><strong>{reports.filter(report => report.status === 'VERIFIED').length}</strong><small>verified by reviewers</small><span className="metric-foot"><i /> Passenger reports</span></article>
          </section>
          <section className="quick-widgets" aria-label="Quick information">
            <button className="widget-card location-widget" onClick={() => setTab('Map')}><span className="widget-illustration"><img src={elderlyCouple} alt="" /></span><span><strong>{location.status === 'tracking' ? 'Your live location is on' : 'Find nearby transport'}</strong><small>{location.status === 'tracking' ? 'Tap to see your position on the map' : 'Share your location to find nearby stops'}</small></span><b>›</b></button>
            <button className="widget-card report-widget" onClick={() => setTab('Reports')}><span className="widget-illustration"><img src={wheelchairTraveller} alt="" /></span><span><strong>Report an access issue</strong><small>Let others know what to expect</small></span><b>›</b></button>
          </section>
          <section className="place-inspiration" aria-label="Accessible places to explore">
            <div className="section-heading"><div><h2>Everyday places, made easier to reach</h2><p>Explore welcoming places around your neighbourhood.</p></div></div>
            <div className="place-inspiration-grid">
              <button onClick={() => setTab('Map')}><img src={shelteredBusStop} alt="Sheltered bus stop with a bench" /><strong>Covered bus stops</strong></button>
              <button onClick={() => setTab('Map')}><img src={shelteredCrossing} alt="Sheltered pedestrian crossing" /><strong>Sheltered crossings</strong></button>
              <button onClick={() => setTab('Map')}><img src={parkBench} alt="Park bench in a green garden" /><strong>Places to rest</strong></button>
              <button onClick={() => setTab('Map')}><img src={shoppingMall} alt="Accessible shopping mall entrance" /><strong>Local destinations</strong></button>
              <button onClick={() => setTab('Map')}><img src={hdbNeighbourhood} alt="Singapore HDB neighbourhood surrounded by greenery" /><strong>Neighbourhood walks</strong></button>
            </div>
          </section>
          <section>
            <div className="section-heading"><div><h2>Demo bus updates</h2><p>Simulated buses on demonstration routes. {lastRefresh ? `Updated ${timeLabel(lastRefresh)}.` : ''}</p></div><button onClick={() => void refresh()}>Refresh</button></div>
            <div className="transport-list">
              {busesUnavailable && <div className="empty-state"><strong>Bus information unavailable</strong><span>{busesUnavailable}</span></div>}
              {buses.map(bus => (
                <article className="transport-card" key={bus.id}>
                  <div className="bus-badge"><img src={singaporeBus} alt="" /><span>{bus.service}</span></div>
                  <div className="transport-info"><strong>{bus.routeName}</strong><span>{bus.direction} · next stop {bus.nextStop}</span></div>
                  <div className="arrival"><strong>{bus.arrival}</strong><span>to next stop (simulated)</span></div>
                  <div className="seat-strip"><span className="availability-dot">●</span><b>{bus.layout.prioritySeats.filter(seat => seat.state === 'AVAILABLE').length} of {bus.layout.prioritySeats.length} priority seats free</b><span>{bus.crowdLevel} crowd · {bus.layout.wheelchairBays.filter(bay => bay.state === 'AVAILABLE').length} wheelchair bay(s) free</span>
                    <button className="link-button" onClick={() => { setSelectedBusId(bus.id); setTab('Map') }}>Details ›</button></div>
                </article>
              ))}
              {mrt.map(line => <article className="transport-card mrt-card" key={line.station}><div className="mrt-badge" style={{ background: line.colour }}><img src={mrtTrain} alt="" /><span>{line.lineCode}</span></div><div className="transport-info"><strong>{line.line}</strong><span>{line.station} · {line.crowding} crowd (simulated)</span></div><div className="arrival"><strong>{line.arrival}</strong><span>next train · lift {line.lift.toLowerCase()}</span></div></article>)}
              {!buses.length && !busesUnavailable && connection === 'loading' && <div className="empty-state"><strong>Loading transport information…</strong></div>}
            </div>
          </section>
          {liftOutages.length > 0 && <section className="alert-card" role="status"><img className="alert-illustration" src={stationLift} alt="" /><div><strong>Lift access update</strong><p>{liftOutages.map(line => `${line.station} lift is ${line.lift.toLowerCase()}`).join('. ')}.</p><small>SIMULATED information · check signs at the station</small></div><button onClick={() => { const place = mapLocations.find(item => item.type === 'Lift'); if (place) setSelectedPlace(place); setTab('Map') }}>View map</button></section>}
          <p className="data-note">Buses, seats, lifts and crowding shown here are simulated for demonstration. They are not a live operator feed.</p>
        </>}

        {tab === 'Journey' && <>
          <section className="page-head journey-page-head"><div><p className="eyebrow">TELL US WHERE YOU'RE GOING</p><h1>Plan a trip</h1><p>Train connections follow the real MRT network. Walking paths follow mapped footpaths. Accessibility still needs checking on the ground.</p></div><div className="journey-art"><img className="journey-station-art" src={stationLift} alt="Isometric accessible MRT station entrance with a glass lift" /><img className="journey-interior-art" src={busInterior} alt="" /></div></section>
          <div className="planner-card">
            <label className="autocomplete-field">Starting point<input aria-label="Starting point" role="combobox" aria-autocomplete="list" aria-expanded={activePlaceField === 'origin'} aria-controls="origin-place-suggestions" autoComplete="off" placeholder="Type a place, or use your location" value={origin} onFocus={() => focusPlaceField('origin')} onBlur={closePlaceSuggestions} onChange={e => editPlaceField('origin', e.target.value)} onKeyDown={e => { if (e.key === 'Escape') closePlaceSuggestions() }} />{originNote && <small className="origin-position-note" data-testid="origin-note">{originNote}</small>}{renderPlaceSuggestions('origin')}</label>
            <div className="origin-actions">
              {!sharing ? <button type="button" onClick={startSharing}>⌖ Use my location</button> : <button type="button" onClick={stopSharing}>Stop sharing location</button>}
              <button type="button" onClick={() => startPicking('origin')}>Pick start on map</button>
            </div>
            {poorFix && <div className="poor-fix-prompt" role="alert">
              <strong>Your location may be up to {Math.round(poorFix.accuracy)} m away.</strong>
              <p>That is not accurate enough to set your starting point automatically. What would you like to do?</p>
              <div><button type="button" onClick={() => confirmFixAsStart(poorFix)}>Use it anyway</button><button type="button" onClick={() => startPicking('origin')}>Pick start on map</button><button type="button" onClick={() => { setPoorFix(null); setOriginSource('manual-text'); document.querySelector<HTMLInputElement>('input[aria-label="Starting point"]')?.focus() }}>Type my start</button></div>
            </div>}
            <label className="destination-field autocomplete-field">Where to?<span className="destination-input-row"><input aria-label="Destination" role="combobox" aria-autocomplete="list" aria-expanded={activePlaceField === 'destination'} aria-controls="destination-place-suggestions" autoComplete="off" value={destination} onFocus={() => focusPlaceField('destination')} onBlur={closePlaceSuggestions} onChange={e => editPlaceField('destination', e.target.value)} onKeyDown={e => { if (e.key === 'Escape') closePlaceSuggestions() }} /><button type="button" className="map-pick-trigger" onClick={() => startPicking('destination')}>Pick on map</button></span>{renderPlaceSuggestions('destination')}</label>
            <p className="place-search-note">Suggestions use <a href="https://photon.komoot.io/" target="_blank" rel="noreferrer">Photon</a>, an OpenStreetMap-based search service. Searching sends the text you type to Photon. Search data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>.</p>
            <div className="constraint-row"><span><b>✓</b> Longest walk {profile.walkingDistance} m · total walking {profile.maxTotalWalk} m · up to {profile.transferTolerance} train change{profile.transferTolerance === 1 ? '' : 's'}</span><button onClick={() => setTab('Profile')}>Change my needs</button></div>
            <button className="primary" disabled={isPlanning} aria-busy={isPlanning} onClick={() => void planJourney()}>{isPlanning ? 'Finding route options…' : 'Compare route options'}</button>
            <p className="routing-data-note">Your start and destination coordinates are sent to the OpenStreetMap walking-route service to draw walking paths. Wheelchair and surface access are not verified.</p>
          </div>
          {plan && <section className="routes" aria-live="polite">
            <h2>Trip options for you</h2>
            {plan.providerNotice && <p className="notice-banner">{plan.providerNotice}</p>}
            {plan.alternatives.map(renderRouteCard)}
            {plan.excluded.length > 0 && plan.recommendedId !== 'no-match' && <div className="route-rejected"><strong>Other options checked but not shown:</strong><ul>{plan.excluded.map(item => <li key={item.id}>{item.label}: {item.reasons.join(' ')}</li>)}</ul></div>}
            {plan.rankingMethod && <p className="data-note">How options are ranked: {plan.rankingMethod}</p>}
            <p className="data-note">{plan.uncertainty}</p>
          </section>}
        </>}

        {tab === 'Map' && <>
          <section className="page-head map-heading"><div><p className="eyebrow">EXPLORE SINGAPORE</p><h1>Access map</h1><p>{pickTarget ? `Tap anywhere on the map to choose your ${pickTarget === 'origin' ? 'starting point' : 'destination'}.` : 'Find stations, demo buses, lifts and reported access issues.'}</p></div><span className={location.status === 'tracking' ? 'map-live-badge tracking' : 'map-live-badge'} data-testid="location-badge"><i /> {locationBadge}</span></section>
          <section className="map-widgets">
            <div className="map-widget location-control">
              <span className="map-widget-icon">⌖</span>
              <div>
                <strong>{location.status === 'tracking' ? 'Live location is on' : sharing ? 'Finding your location…' : 'Location not shared'}</strong>
                {fix ? <small data-testid="location-accuracy"><span className={`fix-chip fix-${fix.quality}`}>{QUALITY_LABEL[fix.quality]}</span> accurate to about {Math.round(fix.accuracy)} m · updated {timeLabel(fix.timestamp)}</small>
                  : <small>{sharing ? 'Waiting for a fresh location fix…' : 'Your location stays on this device.'}</small>}
              </div>
              <button className={sharing ? 'stop-location' : 'locate-button'} onClick={sharing ? stopSharing : startSharing}>{sharing ? 'Stop sharing' : 'Use my location'}</button>
            </div>
            {fix && originSource !== 'gps-confirmed' && <button type="button" className="confirm-start-button" onClick={() => confirmFixAsStart(fix)}>Use this location as my starting point</button>}
            {fix && fix.quality !== 'accurate' && <p className="location-quality-note">{fix.quality === 'poor' ? `Your device reports your position could be up to ${Math.round(fix.accuracy)} m away. Drag the Start marker or pick your start on the map if it is wrong.` : 'Your position is approximate. Check the blue circle covers where you are.'}</p>}
            {locationMessage(location.status) && <p className="location-error" role="alert">{locationMessage(location.status)}</p>}
            {poorFix && <div className="poor-fix-prompt" role="alert"><strong>Location accuracy is low (about {Math.round(poorFix.accuracy)} m).</strong><p>We have not used it as your starting point.</p><div><button type="button" onClick={() => confirmFixAsStart(poorFix)}>Use it anyway</button><button type="button" onClick={() => startPicking('origin')}>Pick start on map</button></div></div>}
            {fix && <div className="nearby-widget"><strong>Closest places to you</strong><div>{nearestPlaces.length ? nearestPlaces.map(({ place, distance }) => <button key={place.id} onClick={() => { setSelectedPlace(place); setFollowUser(false) }}><span>{place.type}</span><b>{place.name}</b><small>{formatDistance(distance)}</small></button>) : <small>Nearby places are loading.</small>}</div></div>}
          </section>
          <section className={pickTarget ? 'destination-picker-card picking' : 'destination-picker-card'}>
            <span className="picker-step">{pickedPoint ? '✓' : '⌖'}</span>
            <div className="picker-copy"><strong>{pickedPoint ? `${pickTarget === 'origin' ? 'Starting point' : 'Destination'} selected` : pickTarget ? 'Tap a point on the map' : 'Choose a place from the map'}</strong><small>{pickedPoint ? `${pickedPoint.name ? `${pickedPoint.name} · ` : ''}${pickedPoint.lat.toFixed(5)}, ${pickedPoint.lng.toFixed(5)}` : 'Pick any point or tap a marked place, then use it in your trip.'}</small></div>
            <div className="picker-actions">
              {pickTarget
                ? <button className="cancel-pick" onClick={() => { setPickTarget(null); setPickedPoint(null) }}>Cancel</button>
                : <><button className="start-pick" onClick={() => startPicking('destination')}>Pick destination</button><button className="start-pick secondary" onClick={() => startPicking('origin')}>Pick start</button></>}
              {pickedPoint && <button className="confirm-pick" onClick={usePickedPoint}>Use as {pickTarget === 'origin' ? 'start' : 'destination'}</button>}
            </div>
          </section>
          <div className="map-tools">
            <label className="map-search"><span aria-hidden="true">⌕</span><input aria-label="Search map places" placeholder="Search a station, bus, lift or place" value={search} onChange={e => setSearch(e.target.value)} /><button aria-label="Clear search" onClick={() => setSearch('')}>×</button></label>
            <div className="map-filters" aria-label="Filter map places">{mapFilters.map(item => <button key={item} className={filter === item ? 'selected' : ''} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div>
          </div>
          <div className="map-layout">
            <div className="map-panel" aria-label="Interactive map of Singapore transport and accessibility places">
              <MapContainer center={SINGAPORE} zoom={12} scrollWheelZoom className={pickTarget ? 'leaflet-map destination-picking' : 'leaflet-map'}>
                <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                <FlyTo target={flyTarget} />
                <FollowUser fix={fix} follow={followUser} onUserPan={() => setFollowUser(false)} />
                <MapClickHandler enabled={pickTarget !== null} onPick={point => { setPickedPoint(point); setSelectedPlace(null) }} />
                {showBuses && busRoutes.map(route => <Polyline key={route.service} positions={route.geometry} pathOptions={{ color: '#14805a', weight: 3, opacity: .35, dashArray: '6 8' }} />)}
                {showBuses && busStops.map(stop => <CircleMarker key={stop.id} center={[stop.lat, stop.lng]} radius={6} pathOptions={{ color: '#14805a', weight: 3, fillColor: '#fffdf7', fillOpacity: 1 }}>
                  <Popup><div className="map-popup"><strong>{stop.name}</strong><span>Demo services {stop.services.join(', ')}</span><small>Simulated stop. Live arrivals need LTA DataMall and are unavailable.</small></div></Popup>
                </CircleMarker>)}
                {filteredPlaces.map(place => {
                  const isRailStation = place.type === 'MRT' || place.type === 'LRT'
                  const markerColor = place.type === 'Hazard' || place.status.toLowerCase().includes('unavailable') ? '#b42318' : place.type === 'Lift' ? '#087e72' : place.type === 'LRT' ? '#7450a5' : '#155eef'
                  return (
                    <CircleMarker key={place.id} center={[place.lat, place.lng]} radius={place.type === 'Hazard' ? 10 : isRailStation ? 5 : 9}
                      pathOptions={{ color: markerColor, fillColor: '#ffffff', fillOpacity: 1, weight: isRailStation ? 2 : 4 }}
                      eventHandlers={{ click: () => { setSelectedPlace(place); setFollowUser(false); if (pickTarget) setPickedPoint({ lat: place.lat, lng: place.lng, name: place.name }) } }}>
                      <Popup><div className="map-popup"><strong>{place.name}</strong>{place.codes && <span>Station codes {place.codes}</span>}<span>{place.type} · {place.status}</span><small>{place.source === 'OPENSTREETMAP' ? 'Station location © OpenStreetMap contributors' : `${place.source} information`}</small></div></Popup>
                    </CircleMarker>
                  )
                })}
                {showBuses && visibleBuses.map(bus => <Marker key={bus.id} position={[bus.lat, bus.lng]} icon={busIcon(bus, bus.id === selectedBusId)} keyboard title={`Demo bus ${bus.service}, ${bus.direction}`}
                  eventHandlers={{ click: () => { setSelectedBusId(bus.id); setFollowUser(false) } }}>
                  <Tooltip direction="top">Bus {bus.service} · {bus.crowdLevel} crowd · next {bus.nextStop} ({bus.arrival}) · simulated</Tooltip>
                </Marker>)}
                {pickedPoint && <CircleMarker center={[pickedPoint.lat, pickedPoint.lng]} radius={13} pathOptions={{ color: '#ffffff', fillColor: '#f08a24', fillOpacity: 1, weight: 4 }}><Popup>Selected point<br />{pickedPoint.lat.toFixed(5)}, {pickedPoint.lng.toFixed(5)}</Popup></CircleMarker>}
                {originCoordinates && originSource !== 'gps-auto' && originSource !== 'gps-pending' && <Marker position={originCoordinates} icon={startIcon} draggable keyboard title="Starting point. Drag to move."
                  eventHandlers={{ dragend: event => { const { lat, lng } = (event.target as L.Marker).getLatLng(); moveStartMarker([lat, lng]) } }} />}
                {fix && <>
                  <Circle center={[fix.lat, fix.lng]} radius={fix.accuracy} className="accuracy-circle" pathOptions={{ color: fix.quality === 'poor' ? '#b45309' : '#155eef', fillColor: fix.quality === 'poor' ? '#f59e0b' : '#155eef', fillOpacity: .12, weight: 2 }} />
                  <CircleMarker center={[fix.lat, fix.lng]} radius={9} className="live-location-dot" pathOptions={{ color: '#ffffff', fillColor: '#155eef', fillOpacity: 1, weight: 3 }}>
                    <Popup>Your location (accurate to about {Math.round(fix.accuracy)} m)<br />Updated {timeLabel(fix.timestamp)}<br /><button type="button" onClick={() => confirmFixAsStart(fix)}>Use as starting point</button></Popup>
                  </CircleMarker>
                </>}
              </MapContainer>
              <button className="map-recenter" onClick={() => { if (fix) { setFollowUser(true); setSelectedPlace(null); setPickedPoint(null) } else startSharing() }} aria-label={fix ? 'Centre map on my location' : 'Turn on my location'}>⌖<span>{fix ? (followUser ? 'Following you' : 'Re-centre') : 'Locate me'}</span></button>
            </div>
            <aside className="map-side-panel">
              <div className="side-panel-heading"><div><h2>Places on this map</h2><p>{filteredPlaces.length} places{showBuses ? ` · ${visibleBuses.length} demo buses` : ''}</p></div><span>ⓘ</span></div>
              <div className="map-legend"><span><i className="legend-mrt" />MRT</span><span><i className="legend-lrt" />LRT</span><span><i className="legend-transport" />Demo bus</span><span><i className="legend-lift" />Lift</span><span><i className="legend-issue" />Access issue</span></div>
              <div className="place-list">
                {showBuses && visibleBuses.map(bus => <button className={selectedBusId === bus.id ? 'place-row chosen' : 'place-row'} key={bus.id} onClick={() => setSelectedBusId(bus.id)}><span className="place-marker bus">{bus.service}</span><span className="place-copy"><strong>Demo bus {bus.service} {bus.direction}</strong><small>Next {bus.nextStop} in {bus.arrival} · {bus.crowdLevel} crowd · simulated</small></span><b>›</b></button>)}
                {filteredPlaces.map(place => <button className={selectedPlace?.id === place.id ? 'place-row chosen' : 'place-row'} key={place.id} onClick={() => { setSelectedPlace(place); setFollowUser(false); if (pickTarget) setPickedPoint({ lat: place.lat, lng: place.lng, name: place.name }) }}><span className={`place-marker ${place.type === 'Hazard' ? 'issue' : place.type === 'Lift' ? 'lift' : place.type === 'LRT' ? 'rail-lrt' : ''}`}>{place.type === 'MRT' ? 'M' : place.type === 'LRT' ? 'L' : place.type === 'Hazard' ? '!' : place.type === 'Lift' ? '↕' : 'B'}</span><span className="place-copy"><strong>{place.name}</strong><small>{place.codes ? `${place.codes} · ` : ''}{place.type} · {place.status}</small></span><b>›</b></button>)}
                {!filteredPlaces.length && !visibleBuses.length && <div className="empty-state"><strong>No places found</strong><span>Try a different search or filter.</span></div>}
              </div>
              <p className="map-data-note">Map tiles and station locations © OpenStreetMap contributors. Station pins show location only. Demo buses (D1–D3) run on simulated services along real roads; their positions, arrivals and seats are not live.</p>
            </aside>
          </div>
          {selectedBus && <BusDetail bus={selectedBus} onClose={() => setSelectedBusId(null)} />}
        </>}

        {tab === 'Reports' && <>
          <section className="page-head"><p className="eyebrow">HELP OTHERS PLAN A BETTER TRIP</p><h1>Report an access issue</h1><p>Reports are saved and marked unverified until a reviewer checks them. Only verified reports are used in trip advice.</p></section>
          <form className="report-form" onSubmit={submitReport} noValidate>
            <label>What is the issue?<select name="category">{categories.map(category => <option key={category}>{category}</option>)}</select></label>
            <label>Where is it?<input name="location" required minLength={3} maxLength={120} placeholder="e.g. Jurong East MRT, exit B" /></label>
            <label>What should people know?<textarea name="description" required minLength={5} maxLength={500} placeholder="Describe the issue" /></label>
            {fix && <label className="checkbox-row"><input type="checkbox" checked={attachLocation} onChange={event => setAttachLocation(event.target.checked)} /> Add my current location to the report (accurate to about {Math.round(fix.accuracy)} m)</label>}
            {reportErrors && <p className="location-error" role="alert">{reportErrors}</p>}
            <button className="primary" type="submit">Submit report for review</button>
          </form>
          <div className="report-list">{reports.map(report => <article key={report.id}><div><span className={`report-status ${report.status.toLowerCase()}`}>{report.status.replace('_', ' ')}</span> <SourceBadge status={report.dataStatus} /><h2>{report.category}</h2><p>{report.description}</p><small>{report.location} · {report.confirmations} confirmations</small></div></article>)}
            {!reports.length && <div className="empty-state"><strong>No reports yet</strong><span>Reports you submit will appear here.</span></div>}
          </div>
        </>}

        {tab === 'Profile' && <>
          <section className="page-head"><p className="eyebrow">PERSONALISE YOUR ROUTES</p><h1>My travel needs</h1><p>MOBILINK checks every walk in a trip against these limits, not just one part.</p></section>
          <div className="profile-card">
            <label>Longest walk without a break <strong>{profile.walkingDistance} metres</strong><input type="range" min="100" max="1500" step="50" value={profile.walkingDistance} onChange={e => { const value = Number(e.target.value); setProfile({ ...profile, walkingDistance: value, maxTotalWalk: Math.max(profile.maxTotalWalk, value) }) }} /><small>Each single walk (for example, from home to the station) must be shorter than this.</small></label>
            <label>Total walking for the whole trip <strong>{profile.maxTotalWalk} metres</strong><input type="range" min="100" max="3000" step="50" value={profile.maxTotalWalk} onChange={e => setProfile({ ...profile, maxTotalWalk: Number(e.target.value) })} /><small>All walks in the trip added together. Walking inside interchange stations is not measured.</small></label>
            <div className="stepper-row"><span>Most train changes I am happy with</span><div><button type="button" aria-label="Fewer train changes" onClick={() => setProfile({ ...profile, transferTolerance: Math.max(0, profile.transferTolerance - 1) })}>−</button><strong aria-live="polite">{profile.transferTolerance}</strong><button type="button" aria-label="More train changes" onClick={() => setProfile({ ...profile, transferTolerance: Math.min(3, profile.transferTolerance + 1) })}>+</button></div></div>
            <label>Maximum trip cost <strong>${profile.maxCost.toFixed(2)}</strong><input type="range" min="1" max="10" step=".5" value={profile.maxCost} onChange={e => setProfile({ ...profile, maxCost: Number(e.target.value) })} /><small>Fares are not available yet, so this cannot be checked. Each route will say so.</small></label>
            {[['wheelchair', 'I use a wheelchair'], ['stepFree', 'I need step-free routes'], ['walkingAid', 'I use a cane or walker'], ['balanceSensitive', 'I need to avoid uneven ground or steps'], ['preferLift', 'I prefer using lifts'], ['fewerTransfers', 'I prefer fewer train changes'], ['restOpportunities', 'I need places to rest']].map(([key, label]) => <button type="button" className="toggle-row" key={key} aria-pressed={profile[key as keyof MobilityProfile] as boolean} onClick={() => setProfile({ ...profile, [key]: !profile[key as keyof MobilityProfile] })}><span>{label}</span><b className={profile[key as keyof MobilityProfile] ? 'toggle on' : 'toggle'} /></button>)}
            <p className="data-note">Step-free access, lifts and resting places are not verified in MOBILINK's data. Routes will say "unknown" rather than claim they are accessible.</p>
            <button className="primary" onClick={() => setTab('Journey')}>Use these needs to plan a trip</button>
          </div>
        </>}
      </main>

      <nav className="bottom-nav" aria-label="Main navigation">
        {navItems.map(item => <button key={item.tab} aria-current={tab === item.tab ? 'page' : undefined} className={tab === item.tab ? 'active' : ''} onClick={() => setTab(item.tab)}><span aria-hidden="true">{item.icon}</span><b>{item.label}</b></button>)}
      </nav>
    </div>
  )
}

export default App
