import type { LatLng } from './types'

export function distanceMetres(a: LatLng, b: LatLng) {
  const toRad = (value: number) => value * Math.PI / 180
  const dLat = toRad(b[0] - a[0])
  const dLng = toRad(b[1] - a[1])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

export function formatDistance(metres: number) {
  if (metres >= 1000) return `${(metres / 1000).toFixed(1)} km`
  return `${Math.round(metres)} m`
}

/** Local east/north metres relative to an origin (equirectangular, fine for walks). */
export function toLocalMetres(origin: LatLng, point: LatLng) {
  const x = (point[1] - origin[1]) * 111320 * Math.cos(origin[0] * Math.PI / 180)
  const y = (point[0] - origin[0]) * 110540
  return { x, y }
}

export function pathLength(points: LatLng[]) {
  let total = 0
  for (let index = 1; index < points.length; index += 1) total += distanceMetres(points[index - 1], points[index])
  return total
}

/** Point at a given distance along a polyline. */
export function pointAlong(points: LatLng[], metres: number): LatLng {
  if (points.length === 0) return [0, 0]
  let remaining = metres
  for (let index = 1; index < points.length; index += 1) {
    const segment = distanceMetres(points[index - 1], points[index])
    if (remaining <= segment && segment > 0) {
      const t = remaining / segment
      return [points[index - 1][0] + (points[index][0] - points[index - 1][0]) * t, points[index - 1][1] + (points[index][1] - points[index - 1][1]) * t]
    }
    remaining -= segment
  }
  return points[points.length - 1]
}

export function boundsOf(points: LatLng[], paddingMetres = 60) {
  const lats = points.map(point => point[0])
  const lngs = points.map(point => point[1])
  const padLat = paddingMetres / 110540
  const padLng = paddingMetres / (111320 * Math.cos((lats[0] || 1.35) * Math.PI / 180))
  return { south: Math.min(...lats) - padLat, north: Math.max(...lats) + padLat, west: Math.min(...lngs) - padLng, east: Math.max(...lngs) + padLng }
}

export type Maneuver = 'depart' | 'arrive' | 'left' | 'right' | 'slight-left' | 'slight-right' | 'sharp-left' | 'sharp-right' | 'straight' | 'uturn'

export function maneuverOf(instruction: string): Maneuver {
  const text = instruction.toLowerCase()
  if (text.startsWith('start')) return 'depart'
  if (text.startsWith('arrive')) return 'arrive'
  if (text.includes('uturn') || text.includes('u-turn')) return 'uturn'
  if (text.includes('sharp left')) return 'sharp-left'
  if (text.includes('sharp right')) return 'sharp-right'
  if (text.includes('slight left')) return 'slight-left'
  if (text.includes('slight right')) return 'slight-right'
  if (text.includes('left')) return 'left'
  if (text.includes('right')) return 'right'
  return 'straight'
}

export const MANEUVER_ROTATION: Record<Maneuver, number> = {
  depart: 0, straight: 0, arrive: 0, left: -90, right: 90, 'slight-left': -45, 'slight-right': 45, 'sharp-left': -135, 'sharp-right': 135, uturn: 180,
}
