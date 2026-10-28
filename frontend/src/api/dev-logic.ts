// Pure helpers for the developer console. No JSON imports, no window, no storage: safe to unit test in node.
import { INGEST_STAGES } from './dev-types'
import type {
  IngestEvent,
  IngestFileState,
  IngestRunRecord,
  IngestStage,
  LogAreaInfo,
  LogEntry,
  LogLevel,
  LogRef,
  TestRow,
  TestSummary,
} from './dev-types'

// ---------- the mock clock ----------

/** The demo data is written as of this moment; show "ago" relative to it, not to the real clock. */
export const MOCK_NOW = '2026-10-20T09:00:00Z'
const loadedAt = Date.now()

/** The mock "now": MOCK_NOW plus the time since the page loaded. */
export function mockNow(): Date {
  return new Date(Date.parse(MOCK_NOW) + (Date.now() - loadedAt))
}

/** The one clock choice: real data reads the real clock, demo data the mock clock. */
export function clockFor(live: boolean): Date {
  return live ? new Date() : mockNow()
}

/** "3 h ago", "2 d ago" relative to `now`: the real clock unless the caller (mock mode) passes `mockNow()`. */
export function formatAgo(iso: string, now: Date = new Date()): string {
  const s = Math.max(0, (now.getTime() - Date.parse(iso)) / 1000)
  if (s < 90) return 'just now'
  if (s < 3600 * 1.5) return `${Math.round(s / 60)} min ago`
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

/** "20 Oct 09:00" in the viewer's own time zone (stored times are UTC; only the display converts). */
export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getDate()} ${mon} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Bucket start: "17:00" for an hour bucket (viewer's zone), "10-22" for a day bucket (UTC date, the way the backend cuts days, so every tab agrees). */
export function bucketLabel(iso: string, unit: 'hour' | 'day'): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return unit === 'hour' ? `${p(d.getHours())}:00` : `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

// ---------- test runs ----------

export function summarizeRun(rows: TestRow[]): TestSummary {
  const total = rows.length
  const hits = rows.filter((r) => r.hit).length
  const sum = (f: (r: TestRow) => number) => rows.reduce((a, r) => a + f(r), 0)
  return {
    total,
    hits,
    hit_rate: total ? hits / total : 0,
    avg_score: total ? sum((r) => r.score) / total : 0,
    avg_ms: total ? sum((r) => r.ms) / total : 0,
  }
}

// ---------- ingest run state ----------

export function emptyFileState(file: string): IngestFileState {
  const stages = {} as IngestFileState['stages']
  for (const s of INGEST_STAGES) stages[s] = { status: 'waiting', done: 0, total: 0, message: '' }
  return { file, stages }
}

export function newRunRecord(runId: string, startedAt: string, files: string[]): IngestRunRecord {
  return { run_id: runId, started_at: startedAt, files: files.map(emptyFileState) }
}

/** Folds one event into a run record (returns a new record). Unknown files are added. */
export function applyIngestEvent(record: IngestRunRecord, event: IngestEvent, at = new Date().toISOString()): IngestRunRecord {
  if (event.type === 'ingest_done') {
    return { ...record, finished_at: at, summary: event.data }
  }
  const file = event.data.file
  const files = record.files.some((f) => f.file === file) ? record.files : [...record.files, emptyFileState(file)]
  const next = files.map((f): IngestFileState => {
    if (f.file !== file) return f
    if (event.type === 'ingest_progress') {
      const d = event.data
      return {
        ...f,
        stages: { ...f.stages, [d.stage]: { status: d.status, done: d.done, total: d.total, message: d.message } },
        // a retry that gets past the failed stage clears the error
        error: f.error && d.stage === f.error.stage && d.status !== 'failed' ? undefined : f.error,
      }
    }
    const failed = INGEST_STAGES.find((s) => f.stages[s].status === 'failed') ?? currentStage(f)
    return { ...f, error: { code: event.data.code, message: event.data.message, stage: failed } }
  })
  return { ...record, files: next }
}

function currentStage(f: IngestFileState): IngestStage {
  const running = INGEST_STAGES.find((s) => f.stages[s].status === 'running')
  if (running) return running
  const lastDone = [...INGEST_STAGES].reverse().find((s) => f.stages[s].status === 'done')
  const idx = lastDone ? INGEST_STAGES.indexOf(lastDone) + 1 : 0
  return INGEST_STAGES[Math.min(idx, INGEST_STAGES.length - 1)]
}

/** A saved run whose stages are still "running" was cut off by a reload: show them as failed with Retry. */
export function markInterrupted(record: IngestRunRecord): IngestRunRecord {
  let changed = false
  const files = record.files.map((f): IngestFileState => {
    const running = INGEST_STAGES.find((s) => f.stages[s].status === 'running')
    if (!running) return f
    changed = true
    return {
      ...f,
      stages: { ...f.stages, [running]: { ...f.stages[running], status: 'failed', message: 'Interrupted by a reload' } },
      error: { code: 'interrupted', message: 'Interrupted by a reload', stage: running },
    }
  })
  return changed ? { ...record, files } : record
}

// ---------- raw logs ----------

const LOG_LINE = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+(DEBUG|INFO|WARN|ERROR)\s+\[([a-z]+)\]\s+(.*)$/

/** One entry per well-formed line; `line` is the 1-based line number in the raw text. */
export function parseLog(text: string): LogEntry[] {
  const out: LogEntry[] = []
  text.split('\n').forEach((raw, i) => {
    const m = LOG_LINE.exec(raw)
    if (m) out.push({ line: i + 1, time: m[1], level: m[2] as LogLevel, area: m[3], message: m[4] })
  })
  return out
}

const HOUR = 3_600_000

/** Events per hour for the 24 hours ending at the hour of `now` (oldest first). */
export function perHour(entries: LogEntry[], now: string): LogAreaInfo['per_hour'] {
  const end = Math.floor(Date.parse(now) / HOUR) * HOUR + HOUR
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const start = end - (24 - i) * HOUR
    return { t: new Date(start).toISOString(), label: `${String(new Date(start).getHours()).padStart(2, '0')}:00`, info: 0, warn: 0, error: 0 }
  })
  for (const e of entries) {
    const idx = Math.floor((Date.parse(e.time) - (end - 24 * HOUR)) / HOUR)
    if (idx < 0 || idx > 23) continue
    if (e.level === 'ERROR') buckets[idx].error++
    else if (e.level === 'WARN') buckets[idx].warn++
    else buckets[idx].info++
  }
  return buckets
}

export function countLevels(entries: LogEntry[]): { errors: number; warnings: number } {
  return {
    errors: entries.filter((e) => e.level === 'ERROR').length,
    warnings: entries.filter((e) => e.level === 'WARN').length,
  }
}

// ---------- raw log links ----------

/** Route of the raw log viewer for a reference (spec section 8). */
export function rawLogPath(ref: LogRef): string {
  const q = new URLSearchParams()
  if (ref.run_id) q.set('run', ref.run_id)
  if (ref.line) q.set('line', String(ref.line))
  if (ref.from) q.set('from', ref.from)
  if (ref.to) q.set('to', ref.to)
  const qs = q.toString()
  return `/dev/logs/raw/${ref.area}${qs ? `?${qs}` : ''}`
}

/** 1-based line to show: the explicit line, else the first entry inside [from, to], else undefined. */
export function targetLine(entries: LogEntry[], opts: { line?: number; from?: string; to?: string }): number | undefined {
  if (opts.line && opts.line > 0) return opts.line
  if (!opts.from && !opts.to) return undefined
  const from = opts.from ? Date.parse(opts.from) : -Infinity
  const to = opts.to ? Date.parse(opts.to) : Infinity
  return entries.find((e) => {
    const t = Date.parse(e.time)
    return t >= from && t <= to
  })?.line
}
