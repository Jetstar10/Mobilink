import { lazy, Suspense, useState } from 'react'
import { hasWebGL, usePrefersReducedMotion } from '../lib/capabilities'
import type { BusLayout, BusSeat, SimBus } from '../lib/types'
import { ErrorBoundary, SourceBadge } from './common'

const BusCutaway3D = lazy(() => import('./BusCutaway3D'))
const STATE_WORD: Record<string, string> = { AVAILABLE: 'Free', OCCUPIED: 'Taken', UNKNOWN: 'Unknown' }

function describe(seat: BusSeat) {
  const kind = seat.kind === 'priority' ? 'Priority seat' : seat.kind === 'wheelchair-bay' ? 'Wheelchair bay' : 'Seat'
  return `${kind} ${seat.id}, ${seat.location}: ${STATE_WORD[seat.state] || 'Unknown'} (simulated)`
}

/** Accessible top-down plan; also the fallback when WebGL is unavailable. */
export function BusPlan2D({ layout, selectedId, onSelect }: { layout: BusLayout; selectedId: string | null; onSelect: (seat: BusSeat) => void }) {
  const cell = (seat: BusSeat) => <button type="button" key={seat.id} className={`plan-seat state-${seat.state.toLowerCase()} kind-${seat.kind}${selectedId === seat.id ? ' selected' : ''}`}
    aria-label={describe(seat)} aria-pressed={selectedId === seat.id} onClick={() => onSelect(seat)}>
    <b>{seat.id}</b><small>{STATE_WORD[seat.state]}</small>
  </button>
  const rows = [1, 2, 3, 4, 5]
  return (
    <div className="bus-plan" role="group" aria-label="Top-down bus plan, front of bus at the top">
      <div className="plan-front">Front · driver <span className="plan-door">Entrance door</span></div>
      <div className="plan-priority">{layout.prioritySeats.map(cell)}</div>
      <div className="plan-middle">
        <span className={`plan-door${layout.ramp.state !== 'OPERATIONAL' ? ' fault' : ''}`}>Exit door · ramp {layout.ramp.state === 'OPERATIONAL' ? 'working' : 'fault'}</span>
        <div className="plan-bays">{layout.wheelchairBays.map(cell)}</div>
      </div>
      <div className="plan-rows">{rows.map(row => <div className="plan-row" key={row}>{layout.regularSeats.filter(seat => seat.row === row).map(cell)}</div>)}</div>
      <div className="plan-front">Rear</div>
    </div>
  )
}

export function BusDetail({ bus, onClose }: { bus: SimBus; onClose: () => void }) {
  const [inside, setInside] = useState(false)
  const [view, setView] = useState<'3d' | '2d'>(hasWebGL() ? '3d' : '2d')
  const [selected, setSelected] = useState<BusSeat | null>(null)
  const reducedMotion = usePrefersReducedMotion()
  const layout = bus.layout
  const freePriority = layout.prioritySeats.filter(seat => seat.state === 'AVAILABLE').length
  const freeBays = layout.wheelchairBays.filter(bay => bay.state === 'AVAILABLE').length
  const freeSeats = layout.regularSeats.filter(seat => seat.state === 'AVAILABLE').length
  const liveSelected = selected ? [...layout.prioritySeats, ...layout.regularSeats, ...layout.wheelchairBays].find(seat => seat.id === selected.id) || null : null
  const plan = <BusPlan2D layout={layout} selectedId={liveSelected?.id || null} onSelect={setSelected} />

  return (
    <section className="bus-detail" aria-label={`Simulated bus ${bus.service} details`}>
      <header className="bus-detail-head">
        <div className="bus-service-chip">{bus.service}</div>
        <div><h3>{bus.routeName}</h3><p data-testid="bus-detail-id">Bus {bus.id} · {bus.direction} · next stop <strong>{bus.nextStop}</strong> in {bus.arrival}</p></div>
        <button type="button" className="bus-detail-close" onClick={onClose} aria-label="Close bus details">×</button>
      </header>
      <p className="bus-disclaimer"><SourceBadge status="SIMULATED" /> {bus.disclaimer}</p>
      <div className="bus-facts">
        <div><span>Crowd level</span><strong className={`crowd-${bus.crowdLevel.toLowerCase()}`}>{bus.crowdLevel}</strong><div className="crowd-bar" aria-hidden="true"><i style={{ width: `${bus.crowding}%` }} /></div><small>{bus.crowding}% (simulated)</small></div>
        <div><span>Priority seats free</span><strong>{freePriority} of {layout.prioritySeats.length}</strong></div>
        <div><span>Wheelchair bays free</span><strong>{freeBays} of {layout.wheelchairBays.length}</strong></div>
        <div><span>Other seats free</span><strong>{freeSeats} of {layout.regularSeats.length}</strong></div>
        <div><span>Boarding ramp</span><strong className={layout.ramp.state === 'OPERATIONAL' ? '' : 'fault-text'}>{layout.ramp.state === 'OPERATIONAL' ? 'Working' : 'Fault reported'}</strong></div>
      </div>
      <div className="bus-stops-columns">
        <div>
          <h4>Upcoming stops</h4>
          <ol className="bus-upcoming">{bus.upcomingStops.map(stop => <li key={stop.id}><span>{stop.name}</span><b>{stop.etaMinutes} min</b></li>)}</ol>
        </div>
        <div>
          <h4>All stops in order</h4>
          <ol className="bus-all-stops">{bus.stops.map(stop => <li key={stop.id} className={stop.passed ? 'passed' : stop.name === bus.nextStop ? 'next' : ''}>{stop.name}{stop.name === bus.nextStop && <small> next</small>}</li>)}</ol>
        </div>
      </div>
      <button type="button" className="primary bus-inside-toggle" aria-expanded={inside} onClick={() => setInside(value => !value)}>{inside ? 'Hide inside view' : 'View inside this bus'}</button>
      {inside && <div className="bus-inside">
        <div className="walk-view-switch" role="group" aria-label="Inside view type">
          <button type="button" aria-pressed={view === '3d'} disabled={!hasWebGL()} onClick={() => setView('3d')}>3D cutaway</button>
          <button type="button" aria-pressed={view === '2d'} onClick={() => setView('2d')}>Seat plan</button>
        </div>
        {!hasWebGL() && <p className="walk-scene-warning" role="status">3D graphics are not available on this device, so the seat plan is shown.</p>}
        {view === '3d' && hasWebGL()
          ? <ErrorBoundary fallback={plan}><Suspense fallback={<p role="status">Loading 3D bus…</p>}>
            <BusCutaway3D layout={layout} service={bus.service} reducedMotion={reducedMotion} selectedId={liveSelected?.id || null} onSelect={setSelected} />
          </Suspense></ErrorBoundary>
          : plan}
        <p className="bus-selected" aria-live="polite">{liveSelected ? describe(liveSelected) : 'Select a seat or bay to see its simulated status.'}</p>
        <div className="bus-legend">
          <span><i style={{ background: '#5fb784' }} />Free</span><span><i style={{ background: '#7b8494' }} />Taken</span>
          <span><i style={{ background: '#f5dda7' }} />Unknown (sensor)</span><span><i style={{ background: '#e0a43a' }} />Priority seat</span>
          <span><i style={{ background: '#7fb3e0' }} />Wheelchair bay</span>
        </div>
      </div>}
    </section>
  )
}
