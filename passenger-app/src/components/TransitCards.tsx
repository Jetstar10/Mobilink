import { useState } from 'react'
import type { JourneyLeg } from '../lib/types'
import { LineBadge, SourceBadge } from './common'

export function MrtLegCard({ leg }: { leg: JourneyLeg }) {
  const [open, setOpen] = useState(false)
  if (!leg.line || !leg.board || !leg.alight) return <GenericTransitCard leg={leg} />
  const stations = leg.intermediateStations || []
  return (
    <article className="mrt-leg-card" style={{ borderLeftColor: leg.line.colour }}>
      <header>
        <LineBadge code={leg.line.code} colour={leg.line.colour} label={leg.line.name} />
        <SourceBadge status="STATIC" label="Network map" />
      </header>
      <p className="mrt-board"><span>Board at</span> <strong>{leg.board.name}</strong> <code>{leg.board.code}</code></p>
      <p className="mrt-direction">Take the train <strong>{leg.direction}</strong>{leg.nextStation && <> — next stop {leg.nextStation}</>}</p>
      <button type="button" className="mrt-stops-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {leg.stops} stop{leg.stops === 1 ? '' : 's'} · about {leg.duration} min (estimate) {open ? '− Hide stations' : '+ Show stations'}
      </button>
      {open && <ol className="mrt-station-list" style={{ '--line-colour': leg.line.colour } as React.CSSProperties}>
        <li className="terminal"><code>{leg.board.code}</code> {leg.board.name} <small>board</small></li>
        {stations.map(station => <li key={station.code}><code>{station.code}</code> {station.name}{station.interchange && <small> interchange</small>}</li>)}
        <li className="terminal"><code>{leg.alight.code}</code> {leg.alight.name} <small>alight</small></li>
      </ol>}
      <p className="mrt-alight"><span>Alight at</span> <strong>{leg.alight.name}</strong> <code>{leg.alight.code}</code></p>
      {leg.serviceNote && <p className="mrt-note">{leg.serviceNote}</p>}
      <p className="mrt-note">{leg.accessibility}</p>
    </article>
  )
}

export function InterchangeCard({ leg }: { leg: JourneyLeg }) {
  if (!leg.fromLine || !leg.toLine) return <GenericTransitCard leg={leg} />
  return (
    <article className="interchange-card">
      <p className="interchange-title">Change trains at <strong>{leg.from}</strong></p>
      <div className="interchange-lines">
        <span><LineBadge code={leg.fromLine.stationCode || leg.fromLine.code} colour={leg.fromLine.colour} /> {leg.fromLine.name}</span>
        <span aria-hidden="true" className="interchange-arrow">→</span>
        <span><LineBadge code={leg.toLine.stationCode || leg.toLine.code} colour={leg.toLine.colour} /> {leg.toLine.name}</span>
      </div>
      <p>Follow signs for the <strong>{leg.toLine.name}</strong> and take the train <strong>{leg.nextDirection}</strong>{leg.nextStation && <> (next stop {leg.nextStation})</>}.</p>
      <ul className="interchange-facts">
        <li><SourceBadge status="UNKNOWN" /> Walking time between platforms: not available. MOBILINK allows about {leg.duration} min (estimate).</li>
        <li><SourceBadge status="UNKNOWN" /> Lift / step-free connection: not verified. Ask station staff if you need a lift.</li>
      </ul>
      {leg.serviceNote && <p className="mrt-note">{leg.serviceNote}</p>}
    </article>
  )
}

function GenericTransitCard({ leg }: { leg: JourneyLeg }) {
  return (
    <article className="mrt-leg-card generic">
      <header><strong>{leg.mode} · {leg.service}</strong><SourceBadge status={leg.dataStatus || 'ESTIMATED'} /></header>
      <p>{leg.instruction}</p>
      {leg.intermediateStations && leg.intermediateStations.length > 0 && <p className="mrt-note">{leg.stops} stops via {leg.intermediateStations.map(stop => stop.name).join(', ')}</p>}
      <p className="mrt-note">{leg.duration} min · {leg.accessibility}</p>
    </article>
  )
}
