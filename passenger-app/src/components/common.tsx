import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { DataStatus } from '../lib/types'

const STATUS_TEXT: Record<DataStatus, string> = {
  LIVE: 'Live',
  STATIC: 'Published data',
  REPORTED: 'Passenger report',
  ESTIMATED: 'Estimate',
  SIMULATED: 'Simulated',
  UNKNOWN: 'Unknown',
  UNAVAILABLE: 'Unavailable',
}

export function SourceBadge({ status, label }: { status: DataStatus | string; label?: string }) {
  const known = (status in STATUS_TEXT ? status : 'UNKNOWN') as DataStatus
  return <span className={`source-badge source-${known.toLowerCase()}`} title={`Data status: ${known}`}>{label || STATUS_TEXT[known]}</span>
}

type BoundaryProps = { fallback: ReactNode; children: ReactNode; onError?: (error: Error) => void }

export class ErrorBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error)
    console.warn('3D view failed; showing the 2D fallback.', error, info.componentStack)
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export function LineBadge({ code, colour, label }: { code: string; colour: string; label?: string }) {
  return <span className="line-badge" style={{ backgroundColor: colour }}><b>{code}</b>{label && <span>{label}</span>}</span>
}
