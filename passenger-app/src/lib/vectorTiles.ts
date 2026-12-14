import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader as Pbf } from 'pbf'
import type { LatLng } from './types'

/**
 * Real map context for the 3D views, decoded from OpenFreeMap vector tiles
 * (OpenMapTiles schema, © OpenMapTiles, data © OpenStreetMap contributors).
 * OpenMapTiles derives render_height from the OSM height tag or building levels and
 * falls back to a default; buildings at the default height are flagged as estimated.
 */
export const VECTOR_TILEJSON = (import.meta.env.VITE_VECTOR_TILEJSON || 'https://tiles.openfreemap.org/planet').replace(/\/+$/, '')
export const MAP_STYLE_URL = import.meta.env.VITE_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/liberty'
const ZOOM = 14
const DEFAULT_RENDER_HEIGHT = 5

export type Bounds = { south: number; north: number; west: number; east: number }
export type ContextBuilding = { rings: LatLng[][]; height: number; minHeight: number; estimated: boolean }
export type ContextRoad = { points: LatLng[]; cls: string }
export type ContextPoi = { name: string; cls: string; subclass: string; point: LatLng }
export type MapContext = { buildings: ContextBuilding[]; parks: LatLng[][][]; roads: ContextRoad[]; pois: ContextPoi[] }

let templatePromise: Promise<string> | null = null
const cache = new Map<string, Promise<MapContext>>()

function tileTemplate() {
  templatePromise ??= fetch(VECTOR_TILEJSON).then(async response => {
    if (!response.ok) throw new Error('Map tiles are unavailable.')
    const data = await response.json() as { tiles?: string[] }
    if (!data.tiles?.[0]) throw new Error('Map tiles are unavailable.')
    return data.tiles[0]
  }).catch(error => {
    templatePromise = null
    throw error
  })
  return templatePromise
}

function tileX(lng: number) { return Math.floor((lng + 180) / 360 * 2 ** ZOOM) }
function tileY(lat: number) {
  const rad = lat * Math.PI / 180
  return Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * 2 ** ZOOM)
}

const inside = (bounds: Bounds, [lat, lng]: LatLng) => lat >= bounds.south && lat <= bounds.north && lng >= bounds.west && lng <= bounds.east
const toLatLng = (ring: number[][]) => ring.map(([lng, lat]) => [lat, lng] as LatLng)

function polygonsOf(geometry: GeoJSON.Geometry): LatLng[][][] {
  if (geometry.type === 'Polygon') return [geometry.coordinates.map(toLatLng)]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map(polygon => polygon.map(toLatLng))
  return []
}

function linesOf(geometry: GeoJSON.Geometry): LatLng[][] {
  if (geometry.type === 'LineString') return [toLatLng(geometry.coordinates)]
  if (geometry.type === 'MultiLineString') return geometry.coordinates.map(toLatLng)
  return []
}

export function loadMapContext(bounds: Bounds): Promise<MapContext> {
  const key = [bounds.south, bounds.north, bounds.west, bounds.east].map(value => value.toFixed(4)).join(',')
  const cached = cache.get(key)
  if (cached) return cached
  const promise = (async () => {
    const template = await tileTemplate()
    const xs = [tileX(bounds.west), tileX(bounds.east)]
    const ys = [tileY(bounds.north), tileY(bounds.south)]
    const tiles: [number, number][] = []
    for (let x = xs[0]; x <= xs[1]; x += 1) for (let y = ys[0]; y <= ys[1]; y += 1) tiles.push([x, y])
    if (tiles.length > 9) throw new Error('This walk is too long for the 3D guide.')
    const context: MapContext = { buildings: [], parks: [], roads: [], pois: [] }
    await Promise.all(tiles.map(async ([x, y]) => {
      const response = await fetch(template.replace('{z}', String(ZOOM)).replace('{x}', String(x)).replace('{y}', String(y)))
      if (!response.ok) throw new Error('Map tiles are unavailable.')
      const tile = new VectorTile(new Pbf(new Uint8Array(await response.arrayBuffer())))
      const building = tile.layers.building
      for (let index = 0; building && index < building.length; index += 1) {
        const feature = building.feature(index)
        const height = Number(feature.properties.render_height ?? DEFAULT_RENDER_HEIGHT)
        const minHeight = Number(feature.properties.render_min_height ?? 0)
        for (const rings of polygonsOf(feature.toGeoJSON(x, y, ZOOM).geometry)) {
          if (rings[0]?.some(point => inside(bounds, point))) {
            context.buildings.push({ rings, height, minHeight, estimated: height === DEFAULT_RENDER_HEIGHT && minHeight === 0 })
          }
        }
      }
      for (const layerName of ['park', 'landcover']) {
        const layer = tile.layers[layerName]
        for (let index = 0; layer && index < layer.length; index += 1) {
          const feature = layer.feature(index)
          if (layerName === 'landcover' && !['grass', 'wood', 'farmland'].includes(String(feature.properties.class))) continue
          for (const rings of polygonsOf(feature.toGeoJSON(x, y, ZOOM).geometry)) {
            if (rings[0]?.some(point => inside(bounds, point))) context.parks.push(rings)
          }
        }
      }
      const transportation = tile.layers.transportation
      for (let index = 0; transportation && index < transportation.length; index += 1) {
        const feature = transportation.feature(index)
        const cls = String(feature.properties.class)
        if (!['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'path'].includes(cls)) continue
        for (const points of linesOf(feature.toGeoJSON(x, y, ZOOM).geometry)) {
          if (points.some(point => inside(bounds, point))) context.roads.push({ points, cls })
        }
      }
      const poi = tile.layers.poi
      for (let index = 0; poi && index < poi.length; index += 1) {
        const feature = poi.feature(index)
        const geometry = feature.toGeoJSON(x, y, ZOOM).geometry
        if (geometry.type !== 'Point' || !feature.properties.name) continue
        const point: LatLng = [geometry.coordinates[1], geometry.coordinates[0]]
        if (inside(bounds, point)) context.pois.push({ name: String(feature.properties.name), cls: String(feature.properties.class), subclass: String(feature.properties.subclass ?? ''), point })
      }
    }))
    return context
  })()
  cache.set(key, promise)
  promise.catch(() => cache.delete(key))
  return promise
}

/** Ray-casting point-in-polygon on lat/lng rings (outer ring only). */
export function pointInRing(point: LatLng, ring: LatLng[]) {
  let insideRing = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [yi, xi] = ring[i]
    const [yj, xj] = ring[j]
    if ((yi > point[0]) !== (yj > point[0]) && point[1] < (xj - xi) * (point[0] - yi) / (yj - yi || 1e-12) + xi) insideRing = !insideRing
  }
  return insideRing
}
