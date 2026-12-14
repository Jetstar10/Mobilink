import { useMemo } from 'react'
import type { JourneyLeg, LatLng } from '../lib/types'

/** Flat isometric fallback drawn from the real route geometry (no WebGL needed). */
export function WalkGuide2D({ leg, activeStep, onSelectStep }: { leg: JourneyLeg; activeStep: number; onSelectStep: (step: number) => void }) {
  const projection = useMemo(() => {
    const all: LatLng[] = [...leg.coordinates, ...leg.steps.map(step => step.coordinate)]
    const minLat = Math.min(...all.map(([lat]) => lat))
    const maxLat = Math.max(...all.map(([lat]) => lat))
    const minLng = Math.min(...all.map(([, lng]) => lng))
    const meanLatitude = (minLat + maxLat) / 2 * Math.PI / 180
    const project = ([lat, lng]: LatLng) => {
      const east = (lng - minLng) * Math.cos(meanLatitude)
      const north = lat - minLat
      return { x: east - north, y: (east + north) / 2 }
    }
    const route = leg.coordinates.map(project)
    const steps = leg.steps.map(step => project(step.coordinate))
    const projected = [...route, ...steps]
    const minX = Math.min(...projected.map(point => point.x)); const maxX = Math.max(...projected.map(point => point.x))
    const minY = Math.min(...projected.map(point => point.y)); const maxY = Math.max(...projected.map(point => point.y))
    const scale = Math.min(330 / (maxX - minX || 1), 120 / (maxY - minY || 1))
    const position = (point: { x: number; y: number }) => ({ x: 240 - (maxX - minX) * scale / 2 + (point.x - minX) * scale, y: 130 - (maxY - minY) * scale / 2 + (maxY - point.y) * scale })
    return { route: route.map(position), steps: steps.map(position) }
  }, [leg.coordinates, leg.steps])
  const path = projection.route.map(point => `${point.x},${point.y}`).join(' ')
  const start = projection.route[0]
  const end = projection.route[projection.route.length - 1]

  return (
    <div className="walk-guide-2d">
      <svg viewBox="0 0 480 260" role="img" aria-label={`Simplified isometric diagram of the walk from ${leg.from} to ${leg.to}. Step ${activeStep + 1} is highlighted.`}>
        <defs><linearGradient id="clay-ground" x1="0" x2="1"><stop offset="0" stopColor="#e2f1e7" /><stop offset="1" stopColor="#f8f7f2" /></linearGradient></defs>
        <ellipse cx="240" cy="232" rx="215" ry="18" fill="#183129" opacity=".1" />
        <polygon points="30,130 240,30 450,130 240,230" fill="url(#clay-ground)" stroke="#c9dccd" strokeWidth="2" />
        <polyline points={path} transform="translate(0 7)" fill="none" stroke="#9cc9a8" strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={path} fill="none" stroke="#fffaf0" strokeWidth="17" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={path} fill="none" stroke="#164e3b" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        {projection.steps.map((point, index) => {
          const active = index === activeStep
          return <g key={index} transform={`translate(${point.x} ${point.y})`} className="guide-2d-waypoint" onClick={() => onSelectStep(index)}>
            <ellipse cy="8" rx="12" ry="6" fill="#183129" opacity=".2" />
            <circle r={active ? 13 : 10} fill={active ? '#164e3b' : '#f5dda7'} stroke="#fffdf7" strokeWidth="2.5" />
            <text y="4" textAnchor="middle" fill={active ? '#fffdf7' : '#183129'} fontSize="10" fontWeight="800">{index + 1}</text>
          </g>
        })}
        {start && <g transform={`translate(${start.x} ${start.y - 26})`}><rect x="-26" y="-12" width="52" height="20" rx="10" fill="#164e3b" /><text y="3" textAnchor="middle" fill="#fffdf7" fontSize="11" fontWeight="800">Start</text></g>}
        {end && <g transform={`translate(${end.x} ${end.y - 26})`}><rect x="-36" y="-12" width="72" height="20" rx="10" fill="#c8862b" /><text y="3" textAnchor="middle" fill="#fffdf7" fontSize="11" fontWeight="800">Destination</text></g>}
      </svg>
      <p className="walk-scene-note">2D guide drawn from the real walking route. Shown because 3D graphics are unavailable or switched off.</p>
    </div>
  )
}
