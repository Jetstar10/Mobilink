import type { JourneyLeg, LatLng } from './types'

export const SINGAPORE: LatLng = [1.3521, 103.8198]

export function modeColor(mode: string, leg?: JourneyLeg) {
  if (mode === 'MRT' && leg?.line) return leg.line.colour
  if (mode === 'Bus') return '#14805a'
  if (mode === 'MRT') return '#2563eb'
  if (mode === 'Walk') return '#e28b20'
  if (mode === 'Transfer') return '#8b5bd6'
  return '#64748b'
}
