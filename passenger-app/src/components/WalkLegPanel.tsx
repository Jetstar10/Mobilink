import { lazy, Suspense, useState } from 'react'
import { hasWebGL, usePrefersReducedMotion } from '../lib/capabilities'
import { formatDistance } from '../lib/geo'
import type { JourneyLeg, MobilityProfile } from '../lib/types'
import type { LiveFix } from '../hooks/useLiveLocation'
import { ErrorBoundary } from './common'
import { WalkGuide2D } from './WalkGuide2D'
import { WalkingNavigator } from './WalkingNavigator'

const WalkScene3D = lazy(() => import('./WalkScene3D'))
const Map3DView = lazy(() => import('./Map3DView'))

type ViewMode = 'steps' | 'map3d' | 'guide3d'

type Props = {
  leg: JourneyLeg
  walkNumber: number
  profile: MobilityProfile
  fix: LiveFix | null
  activeStep: number
  onStepChange: (step: number) => void
  onShowOnMap: () => void
  onShowFullRoute: () => void
}

export function WalkLegPanel({ leg, walkNumber, profile, fix, activeStep, onStepChange, onShowOnMap, onShowFullRoute }: Props) {
  const [mode, setMode] = useState<ViewMode>('steps')
  const [failure, setFailure] = useState('')
  const reducedMotion = usePrefersReducedMotion()
  const webgl = hasWebGL()
  const needs = [
    profile.wheelchair && 'wheelchair access',
    profile.stepFree && 'step-free paths',
    profile.walkingAid && 'walking-aid friendly surfaces',
    profile.balanceSensitive && 'even ground without steps',
    profile.restOpportunities && 'places to rest',
  ].filter(Boolean) as string[]
  const fallback = <WalkGuide2D leg={leg} activeStep={activeStep} onSelectStep={onStepChange} />
  const show3D = (mode === 'map3d' || mode === 'guide3d') && webgl && !failure

  return (
    <article className="walk-leg-panel">
      <header className="walk-leg-head">
        <div><span className="walk-leg-kicker">Walk {walkNumber}</span><h5>{leg.from} → {leg.to}</h5></div>
        <b>{formatDistance(leg.distance)} · about {leg.duration} min</b>
      </header>
      <div className="walk-view-switch" role="group" aria-label="Choose how to view this walk">
        <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>Step by step</button>
        <button type="button" aria-pressed={mode === 'map3d'} onClick={() => { setFailure(''); setMode('map3d') }}>3D map</button>
        <button type="button" aria-pressed={mode === 'guide3d'} onClick={() => { setFailure(''); setMode('guide3d') }}>3D walking guide</button>
      </div>
      <WalkingNavigator leg={leg} walkNumber={walkNumber} activeStep={activeStep} onStepChange={onStepChange} fix={fix} onShowOnMap={onShowOnMap} onShowFullRoute={onShowFullRoute} />
      {mode !== 'steps' && !webgl && <p className="walk-scene-warning" role="status">3D graphics (WebGL) are not available on this device, so a 2D guide is shown instead.</p>}
      {mode !== 'steps' && failure && <p className="walk-scene-warning" role="status">The 3D view could not start ({failure}). A 2D guide is shown instead.</p>}
      {mode !== 'steps' && !show3D && fallback}
      {show3D && <ErrorBoundary fallback={fallback} onError={error => setFailure(error.message)}>
        <Suspense fallback={<p className="walk-scene-status" role="status">Loading 3D view…</p>}>
          {mode === 'guide3d'
            ? <WalkScene3D leg={leg} activeStep={activeStep} onSelectStep={onStepChange} reducedMotion={reducedMotion} />
            : <Map3DView leg={leg} activeStep={activeStep} onSelectStep={onStepChange} reducedMotion={reducedMotion} onFailure={setFailure} />}
        </Suspense>
      </ErrorBoundary>}
      <div className="walk-access-warning">
        <strong>Accessibility not verified.</strong> OpenStreetMap gives the footpath shape but not ramps, kerbs, surface, slope, temporary blockages or resting places.
        {needs.length > 0 && <> You asked for {needs.join(', ')}: check these on the ground or ask for help.</>}
      </div>
    </article>
  )
}
