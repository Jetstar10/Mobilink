import { useSyncExternalStore } from 'react'

let webglResult: boolean | null = null

/** WebGL availability. `?webgl=off` forces the accessible 2D fallback (used by tests). */
export function hasWebGL(): boolean {
  if (webglResult !== null) return webglResult
  if (typeof window === 'undefined') return false
  if (new URLSearchParams(window.location.search).get('webgl') === 'off') {
    webglResult = false
    return false
  }
  try {
    const canvas = document.createElement('canvas')
    webglResult = Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'))
  } catch {
    webglResult = false
  }
  return webglResult
}

const reducedMotionQuery = '(prefers-reduced-motion: reduce)'

function subscribeReducedMotion(callback: () => void) {
  const media = window.matchMedia(reducedMotionQuery)
  media.addEventListener('change', callback)
  return () => media.removeEventListener('change', callback)
}

export function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(reducedMotionQuery).matches, () => false)
}

export function speechAvailable() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
}

export function speak(text: string) {
  if (!speechAvailable()) return false
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'en-SG'
  utterance.rate = 0.92
  window.speechSynthesis.speak(utterance)
  return true
}
