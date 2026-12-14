import { useEffect, useMemo } from 'react'
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import type { JourneyRoute, LatLng } from '../lib/types'
import { SINGAPORE, modeColor } from '../lib/mapStyle'


function FitRouteMap({ points, maxZoom }: { points: LatLng[]; maxZoom: number }) {
  const map = useMap()
  const key = points.length ? `${points[0].join()}-${points[points.length - 1].join()}-${points.length}` : ''
  useEffect(() => {
    if (points.length > 1) map.fitBounds(points, { padding: [24, 24], maxZoom })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key, maxZoom])
  return null
}

function FlyToPoint({ point }: { point: LatLng | null }) {
  const map = useMap()
  const key = point ? point.join() : ''
  useEffect(() => {
    if (point) map.flyTo(point, Math.max(map.getZoom(), 17), { duration: 0.6 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key])
  return null
}

type Props = {
  route: JourneyRoute
  focusedLayer: string
  onFocus: (layer: string) => void
  highlight?: { point: LatLng; label: string } | null
}

export function RouteMap({ route, focusedLayer, onFocus, highlight }: Props) {
  const walkingLayers = useMemo(() => route.legs
    .map((leg, index) => ({ leg, index }))
    .filter(({ leg }) => leg.mode === 'Walk' && leg.coordinates.length > 1)
    .map((item, index) => ({ ...item, id: `walk-${item.index}`, label: `Walk ${index + 1}` })), [route.legs])
  const otherModes = useMemo(() => [...new Set(route.legs
    .filter(leg => leg.mode !== 'Walk' && leg.coordinates.length > 1)
    .map(leg => leg.mode))], [route.legs])
  const visibleLegs = useMemo(() => route.legs.filter((leg, index) =>
    focusedLayer === 'all' || focusedLayer === leg.mode || focusedLayer === `walk-${index}`), [route.legs, focusedLayer])
  const points = useMemo(() => visibleLegs.flatMap(leg => leg.coordinates), [visibleLegs])
  const endpoints = useMemo(() => visibleLegs.filter(leg => leg.mode !== 'Transfer').flatMap(leg => [
    leg.fromCoordinate ? { name: leg.from, point: leg.fromCoordinate } : null,
    leg.toCoordinate ? { name: leg.to, point: leg.toCoordinate } : null,
  ]).filter((stop): stop is { name: string; point: LatLng } => stop !== null)
    .filter((stop, index, all) => all.findIndex(item => item.point[0] === stop.point[0] && item.point[1] === stop.point[1]) === index), [visibleLegs])
  const interchanges = useMemo(() => visibleLegs.filter(leg => leg.mode === 'Transfer' && leg.fromCoordinate), [visibleLegs])
  const maxZoom = focusedLayer.startsWith('walk-') ? 18 : focusedLayer === 'all' ? 14 : 16

  return (
    <>
      <div className="route-layer-controls" role="group" aria-label="Focus the map on a route segment">
        <span>Map focus</span>
        <button type="button" aria-pressed={focusedLayer === 'all'} onClick={() => onFocus('all')}>Full trip</button>
        {walkingLayers.map(layer => <button type="button" key={layer.id} aria-label={`Focus on ${layer.leg.from} to ${layer.leg.to}`} aria-pressed={focusedLayer === layer.id} onClick={() => onFocus(layer.id)}>{layer.label}</button>)}
        {otherModes.map(mode => <button type="button" key={mode} aria-pressed={focusedLayer === mode} onClick={() => onFocus(mode)}>{mode === 'Transfer' ? 'Changes' : mode}</button>)}
      </div>
      <MapContainer center={points[0] || SINGAPORE} zoom={focusedLayer === 'all' ? 12 : maxZoom} scrollWheelZoom className="route-leaflet-map" key={`${route.id}-${focusedLayer}`}>
        <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <FitRouteMap points={points} maxZoom={maxZoom} />
        <FlyToPoint point={highlight?.point || null} />
        {visibleLegs.map((leg, index) => leg.coordinates.length > 1 && <Polyline
          key={`${route.id}-${focusedLayer}-${index}`}
          positions={leg.coordinates}
          pathOptions={{ color: modeColor(leg.mode, leg), weight: leg.mode === 'Walk' ? 7 : 6, opacity: .95 }}
          className={`route-line route-line-${leg.mode.toLowerCase()}`}
        >
          {leg.mode === 'MRT' && leg.line && <Tooltip sticky>{leg.line.name} {leg.direction} · {leg.geometryNote}</Tooltip>}
        </Polyline>)}
        {visibleLegs.filter(leg => leg.mode === 'MRT').flatMap(leg => leg.coordinates.slice(1, -1).map((point, index) =>
          <CircleMarker key={`${leg.from}-${index}-${point.join()}`} center={point} radius={4} pathOptions={{ color: leg.line?.colour || '#2563eb', weight: 2, fillColor: '#ffffff', fillOpacity: 1 }}>
            <Tooltip>{leg.intermediateStations?.[index] ? `${leg.intermediateStations[index].code} ${leg.intermediateStations[index].name}` : 'Station'}</Tooltip>
          </CircleMarker>))}
        {interchanges.map(leg => <CircleMarker key={`x-${leg.from}`} center={leg.fromCoordinate!} radius={10} pathOptions={{ color: '#183129', weight: 3, fillColor: '#f5dda7', fillOpacity: 1 }}>
          <Popup>Change trains at {leg.from}<br />{leg.fromLine?.stationCode} → {leg.toLine?.stationCode} {leg.nextDirection}</Popup>
        </CircleMarker>)}
        {endpoints.map((stop, index) => <CircleMarker key={`${stop.name}-${index}`} center={stop.point} radius={7} pathOptions={{ color: '#ffffff', weight: 3, fillColor: index === 0 ? '#164e3b' : '#c8862b', fillOpacity: 1 }}><Popup>{stop.name}</Popup></CircleMarker>)}
        {highlight && <CircleMarker center={highlight.point} radius={13} className="active-step-marker" pathOptions={{ color: '#183129', weight: 4, fillColor: '#f5dda7', fillOpacity: .95 }}>
          <Tooltip permanent direction="top">{highlight.label}</Tooltip>
        </CircleMarker>}
      </MapContainer>
    </>
  )
}
