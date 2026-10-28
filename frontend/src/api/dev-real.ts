/** Real-API client for the features that already have a backend. Everything else stays on the mock DevClient. */
import { useEffect, useState } from 'react'
import type { AnalyticsReportMap, AnalyticsTab } from './analytics-types'
import type { LogArea, LogLevel, OverviewData } from './dev-types'

export const DEV_API_URL: string = ((import.meta.env.VITE_DEV_API_URL as string | undefined) ?? 'http://localhost:8000').replace(/\/+$/, '')
/** Real developer API by default (pages fall back to mocks when the backend is offline); VITE_DEV_API_MODE=mock forces mocks. */
export function isRealDevApi(): boolean {
  return import.meta.env.VITE_DEV_API_MODE !== 'mock'
}
export const BACKEND_START_HINT = 'cd backend && uv run uvicorn api.app:app --port 8000'

export type RetrievalMode = 'semantic' | 'keyword' | 'hybrid'
export const ALL_MODES: RetrievalMode[] = ['semantic', 'keyword', 'hybrid']

export interface RetrievalHit {
  id: string
  source: string
  location: string
  snippet: string
  metadata: Record<string, unknown>
  raw_score: number
  score: number
  rank: number
  contributions: Record<string, number>
  /** optional: added by the backend later */
  weak?: boolean
  exact_match?: boolean
}

export interface SearchReport {
  query: string
  modes: string[]
  k: number
  filters: Record<string, unknown>
  hits: Record<string, RetrievalHit[]>
  overlap: string[]
  ms: Record<string, number>
  summary: {
    hits_per_mode: Record<string, number>
    overlap_count: number
    fastest_mode: string | null
    top_source_per_mode: Record<string, string | null>
    no_good_match?: boolean
  }
}

export interface SearchRequestBody {
  query: string
  modes?: RetrievalMode[]
  k?: number
  filters?: Record<string, string>
}

export interface RetrievalPrices { chat_in: number; chat_out: number; judge_in: number; judge_out: number; unit: 'usd_per_1m_tokens'; chat_model: string }
/** Model registry entry, USD per 1M tokens */
export interface RegistryModel { id: string; label: string; price_in: number | null; price_out: number | null }
export interface ModelPick { model: string; backup: string; effort: string }
export interface RetrievalConfig { modes: string[]; default_mode: string; k: number; fusion_weight: number; prices?: RetrievalPrices; models?: RegistryModel[]; /** what a new evaluation run starts with */ eval_defaults?: { answer: ModelPick; judge: ModelPick } }

export interface FailedItemBase {
  run_id: string
  /** from the logs; empty when no log line names the run */
  run_name?: string
  source?: string
  file: string
  at: string
  failed_dir: string | null
  files: string[]
}
export interface IngestError extends FailedItemBase { code: string; message: string; stage?: string }
export interface IngestFlag extends FailedItemBase { chunk_index: number; location: string; rule: string; excerpt: string }
export interface IngestFailed { errors: IngestError[]; flags: IngestFlag[] }

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${DEV_API_URL}${path}`, init)
  } catch {
    throw new Error('The backend is not reachable.')
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`
    try {
      const body = (await res.json()) as { detail?: unknown }
      if (typeof body.detail === 'string') detail = body.detail
    } catch { /* keep the status */ }
    throw new Error(detail)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const searchRetrieval = (body: SearchRequestBody) =>
  request<SearchReport>('/retrieval/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
export const getRetrievalConfig = (profileId?: string) =>
  request<RetrievalConfig>(profileId ? `/retrieval/config?profile_id=${encodeURIComponent(profileId)}` : '/retrieval/config')
export const getIngestFailed = () => request<IngestFailed>('/ingest/failed')
/** Link to a quarantined file; `path` is relative to the data folder, as the API returns it. */
export const failedFileUrl = (path: string) => `${DEV_API_URL}/ingest/failed/file?path=${encodeURIComponent(path)}`

export interface VectorPoint {
  id: string; x: number; y: number
  source: string | null; type: string | null; team: string | null; status: string | null; api_key: string | null
  indexed_at: string | null; snippet: string
}
export interface VectorMap { points: VectorPoint[]; duplicates: Array<{ a: string; b: string; cosine: number }>; explained: number
  /** nearest-neighbour links (about 3-5 per chunk, cosine 0..1); absent on older backends, treat as empty */
  neighbours?: Array<{ a: string; b: string; cosine: number }>
}
export interface VectorQueryResult { query: string; x: number; y: number; mode: string; top: Array<{ id: string; score: number; rank: number }> }
export const getVectorMap = () => request<VectorMap>('/vectors/map')

export type BackendStatus = 'checking' | 'online' | 'offline'

/** Pings GET /health once on mount; `recheck()` tries again. */
export function useBackendStatus(): { status: BackendStatus; recheck: () => void } {
  const [status, setStatus] = useState<BackendStatus>('checking')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 4000)
    fetch(`${DEV_API_URL}/health`, { signal: ctl.signal })
      .then((r) => { if (!cancelled) setStatus(r.ok ? 'online' : 'offline') })
      .catch(() => { if (!cancelled) setStatus('offline') })
      .finally(() => clearTimeout(timer))
    return () => { cancelled = true; clearTimeout(timer); ctl.abort() }
  }, [tick])
  return { status, recheck: () => { setStatus('checking'); setTick((t) => t + 1) } }
}

// ---------- logs (GET /logs/..., backend/api/routers/logs.py) ----------

/** The six areas the API serves; the mock files have no eval log. */
export type RealLogArea = LogArea | 'eval'
export const REAL_LOG_AREAS: RealLogArea[] = ['ingest', 'retrieval', 'agent', 'api', 'guards', 'eval']
export function isRealLogArea(v: string | undefined): v is RealLogArea {
  return REAL_LOG_AREAS.includes(v as RealLogArea)
}
export type LogRange = '24h' | '7d' | '30d'
export const LOG_RANGE_LABEL: Record<LogRange, string> = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' }

export interface LogEntryRow { line: number; time: string; level: LogLevel; area: string; message: string; text: string; fields: Record<string, string> }
export interface LogSummary {
  total: number; errors: number; warns: number
  ms: { count: number; min: number; max: number; min_line: number; max_line: number; min_area: string; max_area: string } | null
}
export interface LogEntriesPage { total: number; limit: number; offset: number; entries: LogEntryRow[]; summary?: LogSummary }
export interface LogFieldInfo { name: string; count: number; distinct: number; numeric: boolean; values: Array<{ value: string; count: number }> }
export interface LogFields { area: RealLogArea; range: LogRange | 'all'; total: number; fields: LogFieldInfo[] }
export interface LogRun {
  run_id: string; run_name: string
  /** latest pipeline step seen in the run's lines; empty for older runs */
  phase?: string
  /** user = chat page, console = a developer console tab, empty = unknown */
  source: 'user' | 'console' | ''
  areas: RealLogArea[]; first_time: string; last_time: string; total: number; errors: number; warnings: number
}
export function getLogRuns(range: LogRange) {
  return request<{ runs: LogRun[] }>(`/logs/runs?range=${range}`).then((r) => r.runs)
}
export interface LogBucket { t: string; label: string; info: number; warn: number; error: number; error_share: number }
export interface LogTopMessage { text: string; level: LogLevel; count: number; last_time: string; line: number; run_id?: string; run_name?: string; source?: string; phase?: string }
export interface LogStats {
  area: RealLogArea; range: LogRange; unit: 'hour' | 'day'; since: string; until: string
  lines: number; total: number; counts: Record<LogLevel, number>
  error_share: number; problem_share: number
  buckets: LogBucket[]
  busiest: { t: string; label: string; events: number } | null
  top_messages: LogTopMessage[]
  first_time: string | null; last_time: string | null; first_error_line: number | null
  verdict: string
  /** true when the statistics only count entries matching a `q` filter */
  filtered?: boolean
}
export interface LogRawLine { n: number; text: string; level: LogLevel | null; run_id?: string; run_name?: string; source?: string; phase?: string }
export interface LogRawPage { total: number; from: number; to: number; lines: LogRawLine[] }

export function getLogStats(area: RealLogArea, range: LogRange, q?: string) {
  const p = new URLSearchParams({ range })
  if (q?.trim()) p.set('q', q.trim())
  return request<LogStats>(`/logs/${area}/stats?${p}`)
}
export interface LogEntriesParams { level?: string; text?: string; since?: string; q?: string; limit: number; offset: number }
function entriesParams(q: LogEntriesParams) {
  const p = new URLSearchParams({ limit: String(q.limit), offset: String(q.offset) })
  if (q.level && q.level !== 'all') p.set('level', q.level)
  if (q.text?.trim()) p.set('text', q.text.trim())
  if (q.since) p.set('since', q.since)
  if (q.q?.trim()) p.set('q', q.q.trim())
  return p
}
export const getLogEntriesPage = (area: RealLogArea, q: LogEntriesParams) => request<LogEntriesPage>(`/logs/${area}/entries?${entriesParams(q)}`)
/** All areas at once; `area:` in the query filters which areas answer. */
export const getLogSearch = (q: LogEntriesParams) => request<LogEntriesPage>(`/logs/search?${entriesParams(q)}`)
export const getLogFields = (area: RealLogArea, range: LogRange | 'all') => request<LogFields>(`/logs/${area}/fields?range=${range}`)
export function getLogRawPage(area: RealLogArea, q: { from?: number; to?: number; fromTime?: string; toTime?: string }) {
  const p = new URLSearchParams({ format: 'json' })
  if (q.from) p.set('from', String(q.from))
  if (q.to) p.set('to', String(q.to))
  if (q.fromTime) p.set('from_time', q.fromTime)
  if (q.toTime) p.set('to_time', q.toTime)
  return request<LogRawPage>(`/logs/${area}/raw?${p}`)
}
/** Plain text with line numbers (at most 2000 lines), for "Open plain file". */
export const logPlainUrl = (area: RealLogArea, from = 1) => `${DEV_API_URL}/logs/${area}/raw?from=${from}`
/** The whole history of an area as one download. */
export const logFileUrl = (area: RealLogArea) => `${DEV_API_URL}/logs/${area}/file`

// ---------- analytics (GET /analytics/..., backend/api/routers/analytics.py) ----------
export const getAnalyticsOverview = () => request<OverviewData>('/analytics/overview')
export const getAnalyticsReport = <T extends AnalyticsTab>(tab: T, range: LogRange) =>
  request<AnalyticsReportMap[T]>(`/analytics/reports/${tab}?range=${range}`)
