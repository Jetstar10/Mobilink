import { useEffect, useMemo, useRef, useState } from 'react'
import { distanceMetres, formatDistance, maneuverOf, MANEUVER_ROTATION, type Maneuver } from '../lib/geo'
import { speak, speechAvailable } from '../lib/capabilities'
import type { JourneyLeg } from '../lib/types'
import type { LiveFix } from '../hooks/useLiveLocation'

const AUTO_ADVANCE_RADIUS_M = 20

export function DirectionArrow({ maneuver, size = 96 }: { maneuver: Maneuver; size?: number }) {
  if (maneuver === 'arrive') {
    return <svg className="direction-arrow" width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <circle cx="48" cy="48" r="44" fill="#f5dda7" />
      <path d="M36 22v52M36 24h30l-8 10 8 10H36" fill="none" stroke="#164e3b" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  }
  return <svg className="direction-arrow" width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
    <circle cx="48" cy="48" r="44" fill="#e2f1e7" />
    <g transform={`rotate(${MANEUVER_ROTATION[maneuver]} 48 48)`}>
      <path d="M48 80V26M26 46l22-22 22 22" fill="none" stroke="#164e3b" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  </svg>
}

type Props = {
  leg: JourneyLeg
  walkNumber: number
  activeStep: number
  onStepChange: (step: number) => void
  fix: LiveFix | null
  onShowOnMap?: () => void
  onShowFullRoute?: () => void
}

/** Senior-friendly, one-instruction-at-a-time walking guidance. */
export function WalkingNavigator({ leg, walkNumber, activeStep, onStepChange, fix, onShowOnMap, onShowFullRoute }: Props) {
  const steps = leg.steps
  const [showAll, setShowAll] = useState(false)
  const [speakAloud, setSpeakAloud] = useState(false)
  const lastAutoStep = useRef(-1)
  const step = steps[activeStep]
  const maneuver = step ? maneuverOf(step.instruction) : 'straight'
  const remaining = useMemo(() => steps.slice(activeStep).reduce((total, item) => total + item.distance, 0), [steps, activeStep])
  const nextStep = steps[activeStep + 1]
  const canAutoAdvance = Boolean(fix && fix.quality === 'accurate')

  useEffect(() => {
    if (!fix || fix.quality !== 'accurate' || !nextStep || lastAutoStep.current === activeStep) return
    if (distanceMetres([fix.lat, fix.lng], nextStep.coordinate) <= AUTO_ADVANCE_RADIUS_M) {
      lastAutoStep.current = activeStep
      onStepChange(activeStep + 1)
    }
  }, [fix, nextStep, activeStep, onStepChange])

  useEffect(() => {
    if (speakAloud && step) speak(`${step.instruction}. ${step.distance > 0 ? `Then continue for ${formatDistance(step.distance)}.` : ''}`)
  }, [speakAloud, step])

  if (!step) return null
  const go = (index: number) => onStepChange(Math.max(0, Math.min(steps.length - 1, index)))

  return (
    <section className="walk-navigator" aria-label={`Step-by-step directions for walk ${walkNumber}`}>
      <div className="walk-navigator-head">
        <span className="walk-progress-label">Walk {walkNumber} · Step {activeStep + 1} of {steps.length}</span>
        <span className="walk-remaining">{formatDistance(remaining)} left on this walk</span>
      </div>
      <div className="walk-progress" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={activeStep + 1} aria-label="Walking progress">
        <i style={{ width: `${((activeStep + 1) / steps.length) * 100}%` }} />
      </div>
      <div className="walk-current" aria-live="polite">
        <DirectionArrow maneuver={maneuver} />
        <div>
          <p className="walk-instruction">{step.instruction}</p>
          <p className="walk-distance">{maneuver === 'arrive' ? `You have reached ${leg.to}` : step.distance > 0 ? `Continue for ${formatDistance(step.distance)}` : 'Next instruction follows immediately'}</p>
          {nextStep && <p className="walk-then">Then: {nextStep.instruction}</p>}
        </div>
      </div>
      <div className="walk-controls">
        <button type="button" className="walk-prev" onClick={() => go(activeStep - 1)} disabled={activeStep === 0}>‹ Previous</button>
        <button type="button" className="walk-next" onClick={() => go(activeStep + 1)} disabled={activeStep === steps.length - 1}>Next ›</button>
      </div>
      <p className="walk-gps-note">
        {canAutoAdvance
          ? 'Your location is accurate, so steps move on when you reach each turn. You can still use Previous and Next.'
          : fix ? `Your location is only accurate to about ${Math.round(fix.accuracy)} m, so MOBILINK will not move steps on automatically. Press Next when you reach each turn.`
            : 'Press Next when you reach each turn. MOBILINK does not assume you have completed a step.'}
      </p>
      <div className="walk-secondary">
        {speechAvailable() && <button type="button" aria-pressed={speakAloud} onClick={() => setSpeakAloud(value => !value)}>{speakAloud ? '🔊 Speaking on' : '🔈 Read aloud'}</button>}
        <button type="button" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>{showAll ? 'Hide all directions' : 'View all directions'}</button>
        {onShowOnMap && <button type="button" onClick={onShowOnMap}>Show this walk on map</button>}
        {onShowFullRoute && <button type="button" onClick={onShowFullRoute}>Return to full route</button>}
      </div>
      {showAll && <ol className="walk-all-steps">
        {steps.map((item, index) => <li key={`${item.instruction}-${index}`} className={index === activeStep ? 'active' : ''}>
          <button type="button" onClick={() => go(index)} aria-current={index === activeStep ? 'step' : undefined}>
            <span className="walk-step-number">{index + 1}</span><span>{item.instruction}</span><small>{formatDistance(item.distance)}</small>
          </button>
        </li>)}
      </ol>}
    </section>
  )
}
