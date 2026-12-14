import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MapLibreMap, GeoJSONSource } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { MAP_STYLE_URL } from '../lib/vectorTiles'

// Vite pre-bundles maplibre-gl, which breaks its import.meta.url-relative worker lookup; point it at the real file.
maplibregl.setWorkerUrl(maplibreWorkerUrl)
import { pathLength, pointAlong } from '../lib/geo'
import type { JourneyLeg, LatLng } from '../lib/types'

type Props = {
  leg: JourneyLeg
  activeStep: number
  onSelectStep: (step: number) => void
  reducedMotion: boolean
  onFailure: (message: string) => void
}

const toLngLat = ([lat, lng]: LatLng): [number, number] => [lng, lat]

/** Geographic 3D view: OpenFreeMap vector tiles with extruded OSM buildings and the real walking route. */
export default function Map3DView({ leg, activeStep, onSelectStep, reducedMotion, onFailure }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const playRef = useRef<number | null>(null)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const selectRef = useRef(onSelectStep)
  useEffect(() => { selectRef.current = onSelectStep }, [onSelectStep])

  useEffect(() => {
    if (!container.current) return
    let map: MapLibreMap
    try {
      map = new maplibregl.Map({
        container: container.current,
        style: MAP_STYLE_URL,
        center: toLngLat(leg.coordinates[0]),
        zoom: 16.5,
        pitch: 58,
        bearing: -20,
        attributionControl: { compact: true },
      })
    } catch (error) {
      onFailure(error instanceof Error ? error.message : 'WebGL map could not start.')
      return
    }
    mapRef.current = map
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
    map.on('error', event => { if (!map.loaded() && String(event.error?.message || '').includes('style')) onFailure('Map style could not be loaded.') })
    map.on('load', () => {
      for (const layer of map.getStyle().layers || []) {
        if (layer.type === 'fill-extrusion') map.setLayoutProperty(layer.id, 'visibility', 'none')
      }
      const source = Object.entries(map.getStyle().sources).find(([, value]) => value.type === 'vector')?.[0]
      if (source) {
        map.addLayer({
          id: 'mobilink-buildings',
          type: 'fill-extrusion',
          source,
          'source-layer': 'building',
          minzoom: 14,
          paint: {
            'fill-extrusion-color': ['case', ['all', ['==', ['get', 'render_height'], 5], ['==', ['coalesce', ['get', 'render_min_height'], 0], 0]], '#e1ddd2', '#f3ead6'],
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.92,
          },
        })
      }
      map.addSource('walk', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: leg.coordinates.map(toLngLat) } } })
      map.addLayer({ id: 'walk-casing', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fffdf7', 'line-width': 13 } })
      map.addLayer({ id: 'walk-line', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#164e3b', 'line-width': 7 } })
      map.addSource('steps', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: leg.steps.map((step, index) => ({ type: 'Feature', properties: { index, label: String(index + 1) }, geometry: { type: 'Point', coordinates: toLngLat(step.coordinate) } })) },
      })
      map.addLayer({ id: 'steps-circle', type: 'circle', source: 'steps', paint: { 'circle-radius': 13, 'circle-color': ['case', ['==', ['get', 'index'], activeStep], '#164e3b', '#f5dda7'], 'circle-stroke-color': '#183129', 'circle-stroke-width': 2 } })
      map.addLayer({ id: 'steps-label', type: 'symbol', source: 'steps', layout: { 'text-field': ['get', 'label'], 'text-size': 13, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
        paint: { 'text-color': ['case', ['==', ['get', 'index'], activeStep], '#ffffff', '#183129'] } })
      map.addSource('walker', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addLayer({ id: 'walker', type: 'circle', source: 'walker', paint: { 'circle-radius': 9, 'circle-color': '#e0a43a', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } })
      map.on('click', 'steps-circle', event => { const index = event.features?.[0]?.properties?.index; if (index !== undefined) selectRef.current(Number(index)) })
      map.on('mouseenter', 'steps-circle', () => { map.getCanvas().style.cursor = 'pointer' })
      map.on('mouseleave', 'steps-circle', () => { map.getCanvas().style.cursor = '' })
      new maplibregl.Marker({ color: '#164e3b' }).setLngLat(toLngLat(leg.coordinates[0])).setPopup(new maplibregl.Popup().setText(`Start: ${leg.from}`)).addTo(map)
      new maplibregl.Marker({ color: '#c8862b' }).setLngLat(toLngLat(leg.toCoordinate || leg.coordinates[leg.coordinates.length - 1])).setPopup(new maplibregl.Popup().setText(`Destination: ${leg.to}`)).addTo(map)
      const bounds = leg.coordinates.reduce((box, point) => box.extend(toLngLat(point)), new maplibregl.LngLatBounds(toLngLat(leg.coordinates[0]), toLngLat(leg.coordinates[0])))
      map.fitBounds(bounds, { padding: 60, pitch: 55, bearing: -20, duration: 0 })
      setReady(true)
    })
    return () => {
      if (playRef.current) cancelAnimationFrame(playRef.current)
      map.remove()
      mapRef.current = null
    }
    // The map is created once per walking leg.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leg])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    map.setPaintProperty('steps-circle', 'circle-color', ['case', ['==', ['get', 'index'], activeStep], '#164e3b', '#f5dda7'])
    map.setPaintProperty('steps-label', 'text-color', ['case', ['==', ['get', 'index'], activeStep], '#ffffff', '#183129'])
    const step = leg.steps[activeStep]
    if (!step) return
    const next = leg.steps[activeStep + 1]?.coordinate
    const bearing = next ? (Math.atan2(next[1] - step.coordinate[1], next[0] - step.coordinate[0]) * 180 / Math.PI) : map.getBearing()
    const camera = { center: toLngLat(step.coordinate), zoom: 18, pitch: 60, bearing }
    if (reducedMotion) map.jumpTo(camera)
    else map.easeTo({ ...camera, duration: 1200 })
  }, [activeStep, ready, leg.steps, reducedMotion])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const source = map.getSource('walker') as GeoJSONSource | undefined
    if (!playing) {
      source?.setData({ type: 'FeatureCollection', features: [] })
      return
    }
    const length = pathLength(leg.coordinates)
    const started = performance.now()
    const tick = (now: number) => {
      const distance = ((now - started) / 1000 * Math.max(20, length / 16)) % length
      const point = pointAlong(leg.coordinates, distance)
      source?.setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: toLngLat(point) } })
      if (!reducedMotion) map.jumpTo({ center: toLngLat(point) })
      playRef.current = requestAnimationFrame(tick)
    }
    playRef.current = requestAnimationFrame(tick)
    return () => { if (playRef.current) cancelAnimationFrame(playRef.current) }
  }, [playing, ready, leg.coordinates, reducedMotion])

  const rotate = (delta: number) => mapRef.current?.easeTo({ bearing: mapRef.current.getBearing() + delta, duration: reducedMotion ? 0 : 500 })
  const reset = () => {
    const map = mapRef.current
    if (!map) return
    const bounds = leg.coordinates.reduce((box, point) => box.extend(toLngLat(point)), new maplibregl.LngLatBounds(toLngLat(leg.coordinates[0]), toLngLat(leg.coordinates[0])))
    map.fitBounds(bounds, { padding: 60, pitch: 55, bearing: -20, duration: reducedMotion ? 0 : 800 })
  }

  return (
    <div className="map3d">
      <div className="walk-scene-toolbar" role="group" aria-label="3D map controls">
        <button type="button" onClick={reset}>Reset camera</button>
        <button type="button" onClick={() => rotate(-45)}>↺ Rotate left</button>
        <button type="button" onClick={() => rotate(45)}>↻ Rotate right</button>
        <button type="button" aria-pressed={playing} onClick={() => setPlaying(value => !value)}>{playing ? '❚❚ Pause route playback' : '▶ Play route'}</button>
      </div>
      <div ref={container} className="map3d-canvas" role="region" aria-label={`3D map of the walk from ${leg.from} to ${leg.to}`} />
      {!ready && <p className="walk-scene-status" role="status">Loading 3D map…</p>}
      <div className="walk-scene-legend">
        <span><i className="legend-route" />Walking route (OpenStreetMap)</span>
        <span><i className="legend-building" />Height from map data (OSM height or levels)</span>
        <span><i className="legend-building-est" />Height estimated (no height in map data)</span>
      </div>
      <p className="walk-scene-note">Map © OpenFreeMap, © OpenMapTiles, data © OpenStreetMap contributors. Facility icons are mapped places, not verified on the ground.</p>
    </div>
  )
}
