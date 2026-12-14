import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, Tooltip } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './App.css'
import transportNeighbourhood from '../../shared/illustrations/transport-neighbourhood.svg'

const API = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/+$/, '')
const TOKEN_KEY = 'mobilink-admin-token'
const STALE_AFTER_MS = 30_000

type DataStatus = 'LIVE' | 'STATIC' | 'REPORTED' | 'ESTIMATED' | 'SIMULATED' | 'UNKNOWN' | 'UNAVAILABLE'
type ReportStatus = 'SUBMITTED' | 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED' | 'RESOLVED'

interface AuditEntry { from: string | null; to: string; actor: string; at: string; note: string }
interface Report {
  id: string; category: string; description: string; location: string; lat: number | null; lng: number | null
  status: ReportStatus; timestamp: string; updatedAt?: string; confirmations: number; dataStatus: DataStatus; source?: string; audit: AuditEntry[]
}
interface HistoryPoint { at: string; prioritySeatOccupancy: number; wheelchairBayOccupancy: number; averageCrowding: number }
interface FleetRow { id: string; service: string; crowding: number; crowdLevel: string; nextStop: string; direction: string }
interface SimEvent { type: string; busId: string | null; message: string; actor: string; at: string; dataStatus: DataStatus }
interface Analytics {
  asOf: string
  prioritySeatOccupancy: number | null; wheelchairBayOccupancy: number | null; averageCrowding: number | null
  history: HistoryPoint[]
  liftOutages: number; liftOutageStations: string[]
  reportCounts: Record<ReportStatus, number>
  pendingReports: number; verifiedReports: number
  fleet: FleetRow[]; events: SimEvent[]
  sources: Record<string, DataStatus>
  underservedAreas: { dataStatus: DataStatus; note: string; areas: { name: string; before: number; after: number }[] }
  recommendations: { title: string; detail: string; source: DataStatus }[]
}
interface Health { status: string; mode: string; environment: string; time: string; providers: Record<string, string> }
interface SimStatus { running: boolean; speed: number; demand: string; activeScenario: string; simulationEnabled: boolean }
interface Bus { id: string; service: string; lat: number; lng: number; crowdLevel: string; crowding: number; nextStop: string; routeName: string }
interface BusRoute { service: string; name: string; geometry: [number, number][] }

const TRANSITIONS: Record<ReportStatus, ReportStatus[]> = {
  SUBMITTED: ['UNDER_REVIEW', 'REJECTED'],
  UNDER_REVIEW: ['VERIFIED', 'REJECTED'],
  VERIFIED: ['RESOLVED'],
  REJECTED: ['UNDER_REVIEW'],
  RESOLVED: [],
}
const STATUS_LABEL: Record<ReportStatus, string> = { SUBMITTED: 'Submitted', UNDER_REVIEW: 'Under review', VERIFIED: 'Verified', REJECTED: 'Rejected', RESOLVED: 'Resolved' }
const ACTION_LABEL: Record<ReportStatus, string> = { SUBMITTED: 'Submit', UNDER_REVIEW: 'Start review', VERIFIED: 'Verify', REJECTED: 'Reject', RESOLVED: 'Mark resolved' }
const BUS_SCENARIOS: { type: string; label: string }[] = [
  { type: 'BUS_CROWDED', label: 'Set crowding high' },
  { type: 'SEATS_OCCUPIED', label: 'Priority seats occupied' },
  { type: 'SEATS_AVAILABLE', label: 'Priority seats available' },
  { type: 'BAY_OCCUPIED', label: 'Wheelchair bays occupied' },
  { type: 'BAY_AVAILABLE', label: 'Wheelchair bays available' },
  { type: 'RAMP_FAULT', label: 'Boarding ramp fault' },
  { type: 'CLEAR_BUS', label: 'Clear overrides' },
]
const NETWORK_SCENARIOS: { type: string; label: string }[] = [
  { type: 'LIFT_BREAKDOWN', label: 'Lift breakdown (Jurong East)' },
  { type: 'TRAIN_DISRUPTION', label: 'Train disruption (NEL)' },
  { type: 'PEDESTRIAN_OBSTRUCTION', label: 'Footpath obstruction' },
  { type: 'DEMAND_INCREASE', label: 'Passenger demand increase' },
]
const TABS = ['Overview', 'Reports', 'Fleet & simulation', 'Planning'] as const
type Tab = typeof TABS[number]

class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

function detailMessage(body: unknown, fallback: string) {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail
    if (typeof detail === 'string') return detail
    if (detail && typeof detail === 'object' && 'message' in detail) return String((detail as { message: unknown }).message)
    if (Array.isArray(detail)) return detail.map(item => (item && typeof item === 'object' && 'msg' in item ? String(item.msg) : String(item))).join('; ')
  }
  return fallback
}

function formatTime(iso?: string) {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
function formatDateTime(iso?: string) {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function SourceBadge({ status }: { status?: DataStatus | string }) {
  if (!status) return null
  return <span className={`source-badge source-${status.toLowerCase()}`}>{status}</span>
}

function Kpi({ label, value, unit, note, status, testId }: { label: string; value: number | null | undefined; unit?: string; note: string; status?: DataStatus; testId?: string }) {
  return <article data-testid={testId}>
    <small>{label}</small>
    <strong>{value === null || value === undefined ? '—' : `${value}${unit || ''}`}</strong>
    <span>{note}</span>
    <SourceBadge status={status} />
  </article>
}

/** One series per chart (small multiples), one hue, hover/focus tooltip per sample, table view below. */
function TrendChart({ title, points, field }: { title: string; points: HistoryPoint[]; field: keyof Omit<HistoryPoint, 'at'> }) {
  const [hover, setHover] = useState<number | null>(null)
  const width = 320, height = 120, padX = 30, padY = 12
  const values = points.map(point => point[field])
  const x = (index: number) => padX + (points.length <= 1 ? (width - padX - 8) / 2 : (index * (width - padX - 8)) / (points.length - 1))
  const y = (value: number) => padY + (1 - value / 100) * (height - padY * 2)
  const path = values.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(' ')
  const latest = values.length ? values[values.length - 1] : null
  const active = hover !== null ? points[hover] : null
  return <figure className="trend">
    <figcaption><strong>{title}</strong><span>{latest === null ? 'No samples yet' : `Latest ${latest}%`}</span></figcaption>
    {points.length === 0 ? <p className="empty-state">Waiting for the first simulation sample.</p> :
      <div className="trend-plot">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}: ${points.length} samples, latest ${latest}%`} onMouseLeave={() => setHover(null)}>
          {[0, 50, 100].map(tick => <g key={tick}><line x1={padX} x2={width - 4} y1={y(tick)} y2={y(tick)} className="grid" /><text x={padX - 6} y={y(tick) + 4} textAnchor="end">{tick}%</text></g>)}
          <path d={path} className="trend-line" />
          {points.map((point, index) => <g key={point.at + index}>
            <rect x={x(index) - 9} y={0} width={18} height={height} fill="transparent" tabIndex={0} aria-label={`${formatTime(point.at)}: ${point[field]}%`}
              onMouseEnter={() => setHover(index)} onFocus={() => setHover(index)} onBlur={() => setHover(null)} />
            {(hover === index || index === points.length - 1) && <circle cx={x(index)} cy={y(point[field])} r={4.5} className="trend-dot" />}
          </g>)}
        </svg>
        {active && hover !== null && <div className="trend-tooltip" style={{ left: `${(x(hover) / width) * 100}%` }}><b>{active[field]}%</b><span>{formatTime(active.at)}</span></div>}
      </div>}
  </figure>
}

function App() {
  const [tab, setTab] = useState<Tab>('Overview')
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || '')
  const [tokenDraft, setTokenDraft] = useState('')
  const [authProblem, setAuthProblem] = useState('')
  const [health, setHealth] = useState<Health | null>(null)
  const [analytics, setAnalytics] = useState<Analytics | null>(null)
  const [status, setStatus] = useState<SimStatus | null>(null)
  const [reports, setReports] = useState<Report[]>([])
  const [buses, setBuses] = useState<Bus[]>([])
  const [routes, setRoutes] = useState<BusRoute[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [simulationError, setSimulationError] = useState('')
  const [lastLoaded, setLastLoaded] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [statusFilter, setStatusFilter] = useState<'ALL' | ReportStatus>('ALL')
  const [search, setSearch] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [openAudit, setOpenAudit] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState('')
  const [scenarioChoice, setScenarioChoice] = useState<Record<string, string>>({})
  const refreshing = useRef(false)

  const request = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers)
    if (token) headers.set('Authorization', `Bearer ${token}`)
    if (init.body) headers.set('Content-Type', 'application/json')
    const response = await fetch(`${API}${path}`, { ...init, headers })
    const body = await response.json().catch(() => null)
    if (!response.ok) throw new ApiError(response.status, detailMessage(body, `Request failed (${response.status})`))
    return body as T
  }, [token])

  const refresh = useCallback(async () => {
    if (refreshing.current) return
    refreshing.current = true
    try {
      const healthData = await request<Health>('/api/health')
      setHealth(healthData)
      const reportPath = statusFilter === 'ALL' ? '/api/reports' : `/api/reports?status=${statusFilter}`
      const reportData = await request<{ reports: Report[] }>(reportPath)
      setReports(reportData.reports)
      const simulationResults = await Promise.allSettled([
        request<Analytics>('/api/dashboard/analytics'),
        request<SimStatus>('/api/simulation/status'),
        request<{ buses: Bus[]; routes: BusRoute[] }>('/api/transport/buses'),
      ])
      const [analyticsResult, statusResult, busResult] = simulationResults
      if (analyticsResult.status === 'fulfilled') setAnalytics(analyticsResult.value)
      if (statusResult.status === 'fulfilled') setStatus(statusResult.value)
      if (busResult.status === 'fulfilled') { setBuses(busResult.value.buses); setRoutes(busResult.value.routes || []) }
      const failure = simulationResults.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined
      setSimulationError(failure ? (failure.reason instanceof Error ? failure.reason.message : 'Simulation data unavailable') : '')
      if (analyticsResult.status === 'rejected') setAnalytics(null)
      setLoadError('')
      setLastLoaded(Date.now())
    } catch (error) {
      setLoadError(error instanceof Error ? `Cannot reach the MOBILINK backend at ${API}. ${error.message}` : 'Cannot reach the MOBILINK backend.')
    } finally {
      refreshing.current = false
      setLoading(false)
    }
  }, [request, statusFilter])

  useEffect(() => {
    const first = window.setTimeout(refresh, 0)
    const poll = window.setInterval(refresh, 10_000)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    let socket: WebSocket | null = null
    try {
      socket = new WebSocket(API.replace(/^http/, 'ws') + '/ws')
      socket.onmessage = () => { refresh() }
    } catch { socket = null }
    return () => { window.clearTimeout(first); window.clearInterval(poll); window.clearInterval(clock); socket?.close() }
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5000)
    return () => window.clearTimeout(timer)
  }, [toast])

  async function adminAction(key: string, run: () => Promise<{ message?: string } | unknown>, success: string) {
    setBusyAction(key)
    try {
      const result = await run()
      const message = result && typeof result === 'object' && 'message' in result && typeof result.message === 'string' ? result.message : success
      setToast({ kind: 'ok', text: message })
      setAuthProblem('')
      await refresh()
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setAuthProblem('Administrator sign-in required. Enter the admin token configured on the server (ADMIN_API_TOKEN).')
      else if (error instanceof ApiError && error.status === 503) setAuthProblem(error.message)
      setToast({ kind: 'error', text: error instanceof Error ? error.message : 'Action failed' })
    } finally {
      setBusyAction('')
    }
  }

  const control = (action: string) => adminAction(`control-${action}`, () => request(`/api/simulation/control?action=${encodeURIComponent(action)}`, { method: 'POST' }), 'Simulation updated')
  const scenario = (type: string, busId?: string) => adminAction(`scenario-${type}-${busId || ''}`, () => request('/api/simulation/scenario', { method: 'POST', body: JSON.stringify({ type, busId }) }), 'Scenario applied')
  const moderate = (report: Report, next: ReportStatus) => adminAction(`report-${report.id}-${next}`, async () => {
    const note = notes[report.id]?.trim() || ''
    const result = await request<Report>(`/api/reports/${encodeURIComponent(report.id)}?status=${next}&note=${encodeURIComponent(note)}`, { method: 'PATCH' })
    setNotes(current => ({ ...current, [report.id]: '' }))
    return { message: `${report.id} → ${STATUS_LABEL[result.status]}` }
  }, 'Report updated')

  function saveToken() {
    const value = tokenDraft.trim()
    if (value) sessionStorage.setItem(TOKEN_KEY, value)
    else sessionStorage.removeItem(TOKEN_KEY)
    setToken(value)
    setTokenDraft('')
    setAuthProblem('')
  }

  const visibleReports = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return reports
    return reports.filter(report => [report.id, report.category, report.description, report.location].some(text => text?.toLowerCase().includes(query)))
  }, [reports, search])
  const mappedReports = reports.filter(report => report.lat !== null && report.lng !== null)
  const stale = lastLoaded !== null && now - lastLoaded > STALE_AFTER_MS
  const adminAuth = health?.providers?.adminAuth || 'unknown'
  const simulationMode = health?.mode === 'SIMULATION'

  return <div className="admin">
    <aside>
      <div className="logo"><span>M</span><strong>MOBILINK</strong></div>
      <nav aria-label="Dashboard sections">{TABS.map(item => <button key={item} aria-current={tab === item ? 'page' : undefined} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}><i aria-hidden="true">{item === 'Overview' ? '▦' : item === 'Reports' ? '!' : item === 'Fleet & simulation' ? '▶' : '⌖'}</i><span>{item}</span></button>)}</nav>
      <div className="admin-profile"><span>AD</span><div><strong>{token ? 'Signed in (token)' : 'No admin token'}</strong><small>Admin auth: {adminAuth}</small></div></div>
    </aside>
    <main>
      <header>
        <div><p>Transport accessibility operations</p><h1>{tab}</h1></div>
        <div className="header-status">
          <span className={`live ${stale || loadError ? 'stale' : ''}`} data-testid="freshness" aria-live="polite"><span />{loadError ? 'Backend unreachable' : lastLoaded ? `${stale ? 'Stale · ' : ''}Updated ${formatTime(new Date(lastLoaded).toISOString())}` : 'Loading…'}</span>
          {status && <span className="live">Simulation {status.running ? 'running' : 'paused'} · {status.speed}×</span>}
        </div>
      </header>

      {simulationMode && <div className="sim-banner" role="note"><b>SIMULATION MODE</b> Bus positions, seat/bay occupancy, lift status and the planning scenario on this dashboard are simulated for demonstration. Passenger reports are stored durably and moderated here.</div>}
      {loadError && <div className="error-banner" role="alert">{loadError} <button onClick={refresh}>Retry</button></div>}
      {simulationError && !loadError && <div className="error-banner" role="alert">Simulation data unavailable: {simulationError}</div>}
      {(authProblem || adminAuth === 'token') && <form className="token-form" onSubmit={event => { event.preventDefault(); saveToken() }}>
        <label htmlFor="admin-token">{authProblem || 'Admin actions require the server token.'}</label>
        <input id="admin-token" type="password" autoComplete="off" value={tokenDraft} onChange={event => setTokenDraft(event.target.value)} placeholder={token ? 'Token stored for this tab — enter a new one to replace' : 'Paste admin token'} />
        <button type="submit">{tokenDraft.trim() ? 'Save token' : token ? 'Forget token' : 'Save token'}</button>
        <small>Stored in this browser tab only (sessionStorage).</small>
      </form>}
      {toast && <div className={`toast ${toast.kind}`} role="status">{toast.text}</div>}
      {loading && <p className="loading" aria-live="polite">Loading dashboard data…</p>}

      {!loading && tab === 'Overview' && <>
        <section className="kpis" aria-label="Key indicators">
          <Kpi testId="kpi-priority" label="Priority-seat occupancy" value={analytics?.prioritySeatOccupancy} unit="%" note="Across all simulated buses, now" status={analytics?.sources?.occupancy} />
          <Kpi testId="kpi-bay" label="Wheelchair-bay occupancy" value={analytics?.wheelchairBayOccupancy} unit="%" note="Across all simulated buses, now" status={analytics?.sources?.occupancy} />
          <Kpi testId="kpi-lifts" label="Lift outages" value={analytics?.liftOutages} note={analytics?.liftOutageStations?.length ? analytics.liftOutageStations.join(', ') : 'None in simulation'} status={analytics?.sources?.lifts} />
          <Kpi testId="kpi-pending" label="Reports awaiting review" value={analytics ? analytics.pendingReports : reports.filter(report => report.status === 'SUBMITTED' || report.status === 'UNDER_REVIEW').length} note={`${analytics?.verifiedReports ?? reports.filter(report => report.status === 'VERIFIED').length} verified (affect guidance)`} status="REPORTED" />
        </section>
        <section className="dashboard-grid">
          <article className="panel wide">
            <div className="panel-head"><div><h2>Fleet and report map</h2><p>Simulated demo buses and passenger reports with coordinates</p></div><button onClick={refresh}>Refresh</button></div>
            <div className="admin-map" data-testid="admin-map">
              <MapContainer center={[1.3375, 103.86]} zoom={11} scrollWheelZoom={false} className="admin-leaflet">
                <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                {routes.map(route => <Polyline key={route.service} positions={route.geometry} pathOptions={{ color: '#2f7a57', weight: 3, opacity: 0.45 }} />)}
                {buses.map(bus => <CircleMarker key={bus.id} center={[bus.lat, bus.lng]} radius={9} pathOptions={{ color: '#fffdf7', weight: 2, fillColor: bus.crowdLevel === 'High' ? '#b45309' : '#164e3b', fillOpacity: 1 }}>
                  <Tooltip>{bus.id} · {bus.crowding}% crowding</Tooltip>
                  <Popup><strong>{bus.routeName}</strong><br />Bus {bus.id} · next {bus.nextStop}<br />Crowding {bus.crowding}% ({bus.crowdLevel}) · SIMULATED</Popup>
                </CircleMarker>)}
                {mappedReports.map(report => <CircleMarker key={report.id} center={[report.lat as number, report.lng as number]} radius={8} pathOptions={{ color: '#7f1d1d', weight: 2, fillColor: report.status === 'VERIFIED' ? '#b42318' : '#f5dda7', fillOpacity: 1 }}>
                  <Popup><strong>{report.category}</strong><br />{report.location}<br />{STATUS_LABEL[report.status]} · {report.dataStatus}</Popup>
                </CircleMarker>)}
              </MapContainer>
            </div>
            <div className="map-legend"><span><i className="lg-bus" />Simulated bus</span><span><i className="lg-crowded" />Simulated bus, high crowding</span><span><i className="lg-verified" />Verified report</span><span><i className="lg-pending" />Unverified report</span><span>{reports.length - mappedReports.length} report(s) have no coordinates</span></div>
          </article>
          <article className="panel">
            <div className="panel-head"><h2>Recent reports</h2><button onClick={() => setTab('Reports')}>Moderate</button></div>
            {reports.length === 0 ? <p className="empty-state">No reports yet.</p> :
              <div className="mini-reports">{reports.slice(0, 5).map(report => <div key={report.id}><span className={`dot ${report.status === 'VERIFIED' ? 'green' : report.status === 'REJECTED' ? 'red' : 'amber'}`} /><div><strong>{report.category}</strong><small>{report.location}</small></div><b>{STATUS_LABEL[report.status]}</b></div>)}</div>}
          </article>
          <article className="panel wide">
            <div className="panel-head"><div><h2>Occupancy trend</h2><p>Sampled every 10 s from the bus simulation (last {analytics?.history.length ?? 0} samples)</p></div><SourceBadge status={analytics?.sources?.occupancy} /></div>
            {analytics ? <>
              <div className="trend-grid">
                <TrendChart title="Priority-seat occupancy" points={analytics.history} field="prioritySeatOccupancy" />
                <TrendChart title="Wheelchair-bay occupancy" points={analytics.history} field="wheelchairBayOccupancy" />
                <TrendChart title="Average crowding" points={analytics.history} field="averageCrowding" />
              </div>
              <details className="table-view"><summary>Show as table</summary>
                <table><thead><tr><th>Time</th><th>Priority seats</th><th>Wheelchair bays</th><th>Crowding</th></tr></thead>
                  <tbody>{analytics.history.map(point => <tr key={point.at}><td>{formatTime(point.at)}</td><td>{point.prioritySeatOccupancy}%</td><td>{point.wheelchairBayOccupancy}%</td><td>{point.averageCrowding}%</td></tr>)}</tbody></table>
              </details>
            </> : <p className="empty-state">Occupancy analytics unavailable.</p>}
          </article>
          <article className="panel">
            <div className="panel-head"><h2>Recommended actions</h2><small>Generated from current data</small></div>
            {analytics?.recommendations.length ? <div className="recommendations">{analytics.recommendations.map((item, index) => <div key={index}><span>{index + 1}</span><div><strong>{item.title}</strong><p>{item.detail}</p><SourceBadge status={item.source} /></div></div>)}</div> : <p className="empty-state">Nothing needs attention right now.</p>}
          </article>
        </section>
        <section className="admin-illustration-banner">
          <div><small>DATA SOURCES</small><h2>Know what is live, reported or simulated.</h2>
            <ul className="provider-list">{health ? Object.entries(health.providers).map(([key, value]) => <li key={key}><b>{key.replace(/([A-Z])/g, ' $1').toLowerCase()}</b>: {value}</li>) : <li>Provider status unavailable</li>}</ul>
          </div>
          <img className="admin-neighbourhood-art" src={transportNeighbourhood} alt="" />
        </section>
      </>}

      {!loading && tab === 'Reports' && <section className="report-table-panel">
        <div className="filters">
          <strong data-testid="report-count">{visibleReports.length} report{visibleReports.length === 1 ? '' : 's'}</strong>
          <div className="filter-controls">
            <label>Status<select aria-label="Filter status" value={statusFilter} onChange={event => setStatusFilter(event.target.value as 'ALL' | ReportStatus)}>
              <option value="ALL">All statuses</option>
              {(Object.keys(STATUS_LABEL) as ReportStatus[]).map(key => <option key={key} value={key}>{STATUS_LABEL[key]}{analytics ? ` (${analytics.reportCounts[key] ?? 0})` : ''}</option>)}
            </select></label>
            <label>Search<input type="search" aria-label="Search reports" value={search} onChange={event => setSearch(event.target.value)} placeholder="ID, category or location" /></label>
          </div>
        </div>
        <p className="moderation-rule">Only <b>Verified</b> reports change passenger journey guidance. Allowed moves: Submitted → Under review/Rejected → Verified → Resolved; a rejected report can be reopened.</p>
        {visibleReports.length === 0 ? <p className="empty-state">No reports match these filters.</p> :
          <table><thead><tr><th>Report</th><th>Location</th><th>Status</th><th>Updated</th><th>Moderation</th></tr></thead>
            <tbody>{visibleReports.map(report => <Fragment key={report.id}>
              <tr data-testid={`report-row-${report.id}`}>
                <td><strong>{report.category}</strong><small>{report.description}</small><small className="report-meta">{report.id} · {report.confirmations} confirmation{report.confirmations === 1 ? '' : 's'} · <SourceBadge status={report.dataStatus} /></small></td>
                <td>{report.location}{report.lat === null && <small>No coordinates</small>}</td>
                <td><span className={`table-status ${report.status.toLowerCase()}`}>{STATUS_LABEL[report.status]}</span></td>
                <td>{formatDateTime(report.updatedAt || report.timestamp)}</td>
                <td className="moderation-cell">
                  {TRANSITIONS[report.status].length ? <>
                    <input aria-label={`Moderation note for ${report.id}`} placeholder="Note (optional)" maxLength={300} value={notes[report.id] || ''} onChange={event => setNotes(current => ({ ...current, [report.id]: event.target.value }))} />
                    <div>{TRANSITIONS[report.status].map(next => <button key={next} className={`mod-${next.toLowerCase()}`} disabled={busyAction !== ''} onClick={() => moderate(report, next)}>{ACTION_LABEL[next]}</button>)}</div>
                  </> : <small>No further actions</small>}
                  <button className="audit-toggle" aria-expanded={openAudit === report.id} onClick={() => setOpenAudit(openAudit === report.id ? null : report.id)}>Audit trail ({report.audit.length})</button>
                </td>
              </tr>
              {openAudit === report.id && <tr className="audit-row"><td colSpan={5}>
                <ol className="audit-list">{report.audit.map((entry, index) => <li key={index}><b>{entry.from ? `${STATUS_LABEL[entry.from as ReportStatus] || entry.from} → ` : ''}{STATUS_LABEL[entry.to as ReportStatus] || entry.to}</b> by {entry.actor} · {formatDateTime(entry.at)}{entry.note && <> — “{entry.note}”</>}</li>)}</ol>
              </td></tr>}
            </Fragment>)}</tbody></table>}
      </section>}

      {!loading && tab === 'Fleet & simulation' && <section className="simulation-grid">
        <article className="panel control-panel">
          <div className="panel-head"><h2>Simulation control</h2><span className="mode">SIMULATED</span></div>
          {status ? <>
            <div className="controls"><button className="start" disabled={busyAction !== ''} onClick={() => control('start')}>▶ Start</button><button disabled={busyAction !== ''} onClick={() => control('pause')}>Ⅱ Pause</button><button disabled={busyAction !== ''} onClick={() => control('reset')}>↻ Reset</button></div>
            <label>Simulation speed<select onChange={event => control(event.target.value)} value={String(status.speed)}><option value="1">1× Normal</option><option value="2">2× Fast</option><option value="4">4× Very fast</option><option value="10">10× Demo</option></select></label>
            <label>Passenger demand<select onChange={event => control(event.target.value)} value={status.demand.toLowerCase()}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
            <div className="status-strip"><span>Running: <b>{status.running ? 'Yes' : 'No'}</b></span><span>Demand: <b>{status.demand}</b></span><span>Latest: <b>{status.activeScenario}</b></span></div>
            <h3 className="sub-head">Network scenarios</h3>
            <div className="network-scenarios">{NETWORK_SCENARIOS.map(item => <button key={item.type} disabled={busyAction !== ''} onClick={() => scenario(item.type)}><span>{item.label}</span><b>Run ›</b></button>)}</div>
          </> : <p className="empty-state">Simulation controls unavailable{simulationError ? `: ${simulationError}` : '.'}</p>}
        </article>
        <article className="panel fleet-panel">
          <div className="panel-head"><div><h2>Fleet</h2><p>Changes appear in the passenger app within seconds (WebSocket push)</p></div><SourceBadge status="SIMULATED" /></div>
          {analytics?.fleet.length ? <table className="fleet-table"><thead><tr><th>Bus</th><th>Next stop</th><th>Crowding</th><th>Scenario</th></tr></thead>
            <tbody>{analytics.fleet.map(bus => <tr key={bus.id} data-testid={`fleet-${bus.id}`}>
              <td><strong>{bus.id}</strong><small>{bus.direction}</small></td>
              <td>{bus.nextStop}</td>
              <td><span className={`crowd crowd-${bus.crowdLevel.toLowerCase()}`}>{bus.crowding}% · {bus.crowdLevel}</span></td>
              <td className="fleet-action">
                <select aria-label={`Scenario for bus ${bus.id}`} value={scenarioChoice[bus.id] || 'BUS_CROWDED'} onChange={event => setScenarioChoice(current => ({ ...current, [bus.id]: event.target.value }))}>
                  {BUS_SCENARIOS.map(item => <option key={item.type} value={item.type}>{item.label}</option>)}
                </select>
                <button disabled={busyAction !== ''} onClick={() => scenario(scenarioChoice[bus.id] || 'BUS_CROWDED', bus.id)}>Apply</button>
              </td>
            </tr>)}</tbody></table> : <p className="empty-state">No simulated buses available.</p>}
          <h3 className="sub-head">Recent events</h3>
          {analytics?.events.length ? <ul className="event-list">{analytics.events.map((event, index) => <li key={index}><time>{formatTime(event.at)}</time><span>{event.message}</span><small>{event.actor}</small></li>)}</ul> : <p className="empty-state">No scenarios run yet.</p>}
        </article>
      </section>}

      {!loading && tab === 'Planning' && <section className="dashboard-grid">
        <article className="panel wide">
          <div className="panel-head"><div><h2>Coverage improvement scenario</h2><p>{analytics?.underservedAreas.note || 'Unavailable'}</p></div><SourceBadge status={analytics?.underservedAreas.dataStatus} /></div>
          {analytics ? <div className="area-list">{analytics.underservedAreas.areas.map(area => <div key={area.name}><strong>{area.name}</strong>
            <div aria-label={`Assumed current ${area.before}%`}><span style={{ width: `${area.before}%` }} /><b>{area.before}% assumed now</b></div>
            <div aria-label={`Assumed after ${area.after}%`}><span className="after" style={{ width: `${area.after}%` }} /><b>{area.after}% assumed after</b></div></div>)}</div> : <p className="empty-state">Planning scenario unavailable.</p>}
        </article>
        <article className="panel"><div className="panel-head"><h2>Read this first</h2></div>
          <p className="assumption">These neighbourhood figures are an illustrative scenario with assumed values. They are not measured coverage and have not been adopted or validated by any transport authority. Use real ridership and network data before planning decisions.</p>
        </article>
      </section>}
    </main>
  </div>
}
export default App
