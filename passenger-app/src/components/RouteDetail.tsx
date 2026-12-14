import { useCallback, useMemo, useRef, useState } from 'react'
import { formatDistance } from '../lib/geo'
import type { JourneyRoute, LatLng, MobilityProfile } from '../lib/types'
import type { LiveFix } from '../hooks/useLiveLocation'
import { RouteMap } from './RouteMap'
import { modeColor } from '../lib/mapStyle'
import { InterchangeCard, MrtLegCard } from './TransitCards'
import { WalkLegPanel } from './WalkLegPanel'
import { SourceBadge } from './common'

type Props = { route: JourneyRoute; profile: MobilityProfile; fix: LiveFix | null }

export function RouteDetail({ route, profile, fix }: Props) {
  const [focusedLayer, setFocusedLayer] = useState('all')
  const [activeSteps, setActiveSteps] = useState<Record<number, number>>({})
  const [highlight, setHighlight] = useState<{ point: LatLng; label: string } | null>(null)
  const mapRef = useRef<HTMLDivElement>(null)
  const walkLegs = useMemo(() => route.legs.map((leg, index) => ({ leg, index })).filter(({ leg }) => leg.mode === 'Walk' && leg.coordinates.length > 1 && leg.steps.length > 0), [route.legs])
  const visibleLegs = route.legs.filter(leg => !(leg.mode === 'Walk' && leg.distance === 0))

  const setStep = useCallback((legIndex: number, step: number) => {
    setActiveSteps(current => ({ ...current, [legIndex]: step }))
    const leg = route.legs[legIndex]
    const target = leg.steps[step]
    if (target) setHighlight({ point: target.coordinate, label: `Step ${step + 1}: ${target.instruction}` })
  }, [route.legs])

  const scrollToMap = () => mapRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })

  return (
    <section className="route-detail-panel" aria-label={`${route.label} map and itinerary`}>
      <div className="route-map-column" ref={mapRef}>
        <div className="route-detail-heading"><div><h4>Interactive trip map</h4><p>Choose a walk to zoom in to its street-level path.</p></div><SourceBadge status="ESTIMATED" label="Walks: OSM routed" /></div>
        <RouteMap route={route} focusedLayer={focusedLayer} onFocus={layer => { setFocusedLayer(layer); setHighlight(null) }} highlight={highlight} />
        <div className="route-map-legend">
          {route.legs.filter(leg => leg.mode === 'MRT' && leg.line).map(leg => <span key={`${leg.line!.id}-${leg.from}`}><i style={{ backgroundColor: leg.line!.colour }} />{leg.line!.name}</span>)}
          <span><i style={{ backgroundColor: modeColor('Walk') }} />Walk</span>
          {route.transfers > 0 && <span><i style={{ backgroundColor: '#f5dda7', border: '2px solid #183129' }} />Change trains</span>}
        </div>
        <p className="route-map-disclaimer">Train lines are drawn straight between stations (not the track). Walking lines follow the OpenStreetMap footpath network. Map data © OpenStreetMap contributors.</p>
      </div>
      <div className="route-steps-column">
        <div className="route-detail-heading"><div><h4>Trip steps</h4><p>{visibleLegs.length} parts · about {route.duration} min in total (estimate)</p></div></div>
        <ol className="itinerary-list">{visibleLegs.map((leg, index) => {
          const legIndex = route.legs.indexOf(leg)
          return <li className={`itinerary-step itinerary-${leg.mode.toLowerCase()}`} key={`${route.id}-${legIndex}`}>
            <span className="step-number" style={{ backgroundColor: modeColor(leg.mode, leg) }}>{index + 1}</span>
            <div className="step-copy">
              {leg.mode === 'MRT' && <MrtLegCard leg={leg} />}
              {leg.mode === 'Transfer' && <InterchangeCard leg={leg} />}
              {leg.mode === 'Walk' && <div className="walk-summary">
                <strong>Walk {formatDistance(leg.distance)} · about {leg.duration} min</strong>
                <span>{leg.from} → {leg.to}</span>
                {leg.steps.length > 0 && <button type="button" onClick={() => { setFocusedLayer(`walk-${legIndex}`); document.getElementById(`walk-guide-${route.id}-${legIndex}`)?.scrollIntoView({ block: 'start' }) }}>Open step-by-step directions</button>}
              </div>}
              {!['MRT', 'Transfer', 'Walk'].includes(leg.mode) && <div className="walk-summary"><strong>{leg.mode} · {leg.service}</strong><span>{leg.instruction}</span></div>}
            </div>
          </li>
        })}</ol>
      </div>
      {walkLegs.length > 0 && <div className="walk-guide-list">
        <h4 className="walk-guide-title">Walking directions</h4>
        {walkLegs.map(({ leg, index }, walkIndex) => <div id={`walk-guide-${route.id}-${index}`} key={`${route.id}-${index}`}>
          <WalkLegPanel leg={leg} walkNumber={walkIndex + 1} profile={profile} fix={fix} activeStep={activeSteps[index] ?? 0}
            onStepChange={step => setStep(index, step)}
            onShowOnMap={() => { setFocusedLayer(`walk-${index}`); setStep(index, activeSteps[index] ?? 0); scrollToMap() }}
            onShowFullRoute={() => { setFocusedLayer('all'); setHighlight(null); scrollToMap() }} />
        </div>)}
      </div>}
    </section>
  )
}
