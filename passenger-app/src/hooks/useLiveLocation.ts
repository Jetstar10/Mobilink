import { useCallback, useEffect, useRef, useState } from 'react'

export type FixQuality = 'accurate' | 'moderate' | 'poor'
export type LocationStatus = 'off' | 'requesting' | 'tracking' | 'denied' | 'timeout' | 'unavailable' | 'unsupported' | 'insecure'
export type LiveFix = { lat: number; lng: number; accuracy: number; timestamp: number; quality: FixQuality }

/** Fixes older than this when they arrive are treated as stale cached positions. */
export const STALE_FIX_MS = 30_000
export const ACCURATE_LIMIT_M = 30
export const MODERATE_LIMIT_M = 100

export function qualityOf(accuracy: number): FixQuality {
  if (accuracy <= ACCURATE_LIMIT_M) return 'accurate'
  if (accuracy <= MODERATE_LIMIT_M) return 'moderate'
  return 'poor'
}

export const QUALITY_LABEL: Record<FixQuality, string> = {
  accurate: 'Accurate location',
  moderate: 'Approximate location',
  poor: 'Poor location accuracy',
}

const ERROR_MESSAGES: Record<string, string> = {
  denied: 'Location permission was not granted. You can allow it in your browser settings, or type or pick your starting point instead.',
  timeout: 'Finding your location is taking too long. MOBILINK will keep trying; you can also type or pick your starting point.',
  unavailable: 'Your device cannot determine its location right now. Check that location services are on, or pick your starting point on the map.',
  unsupported: 'This browser does not support location. You can still type or pick your starting point.',
  insecure: 'Live location needs a secure connection (HTTPS) or localhost.',
}

export function locationMessage(status: LocationStatus) {
  return ERROR_MESSAGES[status] || ''
}

/**
 * Browser geolocation with one watcher at most.
 * - high accuracy, no cached positions (maximumAge 0), stale fixes ignored
 * - a generation counter makes callbacks from a stopped watcher harmless
 * - a newer but much less accurate fix does not replace a good recent fix
 */
export function useLiveLocation(onFix?: (fix: LiveFix) => void) {
  const [status, setStatus] = useState<LocationStatus>('off')
  const [fix, setFix] = useState<LiveFix | null>(null)
  const [watching, setWatching] = useState(false)
  const watchId = useRef<number | null>(null)
  const generation = useRef(0)
  const fixRef = useRef<LiveFix | null>(null)
  const onFixRef = useRef(onFix)
  useEffect(() => { onFixRef.current = onFix }, [onFix])

  const clearWatcher = useCallback(() => {
    if (watchId.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
    setWatching(false)
  }, [])

  const stop = useCallback(() => {
    generation.current += 1
    clearWatcher()
    fixRef.current = null
    setFix(null)
    setStatus('off')
  }, [clearWatcher])

  const start = useCallback(() => {
    if (watchId.current !== null) return
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setStatus('unsupported')
      return
    }
    if (!window.isSecureContext) {
      setStatus('insecure')
      return
    }
    generation.current += 1
    const myGeneration = generation.current
    setStatus('requesting')
    setWatching(true)
    watchId.current = navigator.geolocation.watchPosition(
      position => {
        if (myGeneration !== generation.current) return
        const timestamp = position.timestamp || Date.now()
        if (Date.now() - timestamp > STALE_FIX_MS) return
        const next: LiveFix = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: Math.max(0, position.coords.accuracy || 0),
          timestamp,
          quality: qualityOf(position.coords.accuracy || Infinity),
        }
        const previous = fixRef.current
        const accept = !previous || next.accuracy <= previous.accuracy * 1.5 || timestamp - previous.timestamp > 15_000
        if (!accept) return
        fixRef.current = next
        setFix(next)
        setStatus('tracking')
        onFixRef.current?.(next)
      },
      error => {
        if (myGeneration !== generation.current) return
        if (error.code === error.PERMISSION_DENIED) {
          generation.current += 1
          clearWatcher()
          fixRef.current = null
          setFix(null)
          setStatus('denied')
          return
        }
        // Timeouts and temporary unavailability: keep the watcher running and keep any recent fix.
        if (!fixRef.current) setStatus(error.code === error.TIMEOUT ? 'timeout' : 'unavailable')
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    )
  }, [clearWatcher])

  useEffect(() => () => {
    generation.current += 1
    clearWatcher()
  }, [clearWatcher])

  return { status, fix, start, stop, active: watching }
}
