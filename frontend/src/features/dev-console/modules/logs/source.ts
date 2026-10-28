import { useMemo } from 'react'
import {
  getLogEntriesPage, getLogFields, getLogRuns, getLogRawPage, getLogSearch, getLogStats, logFileUrl, logPlainUrl, REAL_LOG_AREAS,
  type LogEntriesPage, type LogEntryRow, type LogFields, type LogRange, type LogRawPage, type LogRun, type LogStats, type RealLogArea,
} from '../../../../api/dev-real'
import type { BackendStatus } from '../../../../api/backend-status'
import { useBackendStatus } from '../../useBackendStatus'
import type { DevClient, LogLevel } from '../../../../api/dev-types'
import { LOG_AREAS } from '../../../../api/dev-types'
import { mockNow, parseLog, targetLine } from '../../../../api/dev-logic'
import { useDevClient } from '../../context'
import { RAW_PAGE } from './logic'
import { compileQuery, messageText, parseFields, summarize, tryParse, type Predicate } from './query'

export interface EntriesQuery { level?: string; text?: string; since?: string; /** filter language, see query/lang.ts */ q?: string; limit: number; offset: number }
export interface RawQuery { from?: number; to?: number; fromTime?: string; toTime?: string }

/** Where the Logs page and the raw viewer get data: the real API, or the mock files when the backend is offline. */
export interface LogsSource {
  live: boolean
  areas: RealLogArea[]
  now(): Date
  /** with `q` only matching entries are counted (the chart follows the search box) */
  stats(area: RealLogArea, range: LogRange, q?: string): Promise<LogStats>
  entries(area: RealLogArea, q: EntriesQuery): Promise<LogEntriesPage>
  /** all areas at once; `area:` in the query filters which areas answer */
  search(q: EntriesQuery): Promise<LogEntriesPage>
  /** field names with counts and top values, for the search suggestions */
  fields(area: RealLogArea, range: LogRange | 'all'): Promise<LogFields>
  raw(area: RealLogArea, q: RawQuery): Promise<LogRawPage>
  /** parent level: the runs (ingest, evaluation, chat requests) that wrote log lines in the range */
  runs(range: LogRange): Promise<LogRun[]>
  /** real API only: server URLs for the plain file and the download */
  urls?: { plain(area: RealLogArea, from: number): string; download(area: RealLogArea): string }
}

export const realSource: LogsSource = {
  live: true,
  areas: REAL_LOG_AREAS,
  now: () => new Date(),
  stats: getLogStats,
  entries: getLogEntriesPage,
  search: getLogSearch,
  fields: getLogFields,
  raw: getLogRawPage,
  runs: getLogRuns,
  urls: { plain: logPlainUrl, download: logFileUrl },
}

const mockText = (c: DevClient, area: RealLogArea) => (area === 'eval' ? Promise.resolve('') : c.getRawLog(area))

const share = (n: number, total: number) => (total ? Math.round((n / total) * 1000) / 10 : 0)

/** Rows of the mock log with their key=value fields read out, as the backend reader does. */
function mockRows(all: ReturnType<typeof parseLog>, area: string): LogEntryRow[] {
  return all.map((e) => ({ ...e, area: e.area || area, text: messageText(e.message), fields: parseFields(e.message) }))
}

/** The query as a predicate, or a readable error like the API's 400. */
function mockPredicate(q: string | undefined, now: Date): Predicate | undefined {
  if (!q?.trim()) return undefined
  const parsed = tryParse(q)
  if (parsed.error) throw new Error(`Invalid query: ${parsed.error.message}`)
  return compileQuery(parsed.ast, now)
}

/** The mock files shaped like the API. Statistics cover the mock's 24 hours whatever the range; top messages are not computed. */
export function mockSource(c: DevClient): LogsSource {
  /** Filters, orders and pages mock rows the way the API does (newest first; across areas by time). */
  function page(all: LogEntryRow[], q: EntriesQuery, byTime = false): LogEntriesPage {
    const needle = q.text?.trim().toLowerCase()
    const from = q.since ? Date.parse(q.since) : -Infinity
    const pred = mockPredicate(q.q, mockNow())
    const rows = all
      .filter((e) => (!q.level || q.level === 'all' || e.level === q.level) && (!needle || e.message.toLowerCase().includes(needle)) && Date.parse(e.time) >= from && (!pred || pred(e)))
      .sort((a, b) => (byTime ? Date.parse(b.time) - Date.parse(a.time) || a.area.localeCompare(b.area) || b.line - a.line : b.line - a.line))
    return { total: rows.length, limit: q.limit, offset: q.offset, entries: rows.slice(q.offset, q.offset + q.limit), summary: summarize(rows) }
  }

  return {
    live: false,
    areas: LOG_AREAS,
    now: () => mockNow(),
    async stats(area, range, q) {
      const infos = await c.getLogIndex()
      const info = infos.find((i) => i.area === area)
      const entries = parseLog(await mockText(c, area))
      const pred = mockPredicate(q, mockNow())
      let per = info?.per_hour ?? []
      if (pred) {
        const rows = mockRows(entries, area).filter(pred)
        per = per.map((b) => {
          const lo = Date.parse(b.t)
          const inside = rows.filter((e) => Date.parse(e.time) >= lo && Date.parse(e.time) < lo + 3_600_000)
          return { ...b, info: inside.filter((e) => e.level === 'INFO' || e.level === 'DEBUG').length, warn: inside.filter((e) => e.level === 'WARN').length, error: inside.filter((e) => e.level === 'ERROR').length }
        })
      }
      const sum = (k: 'info' | 'warn' | 'error') => per.reduce((s, b) => s + b[k], 0)
      const counts: Record<LogLevel, number> = { DEBUG: 0, INFO: sum('info'), WARN: sum('warn'), ERROR: sum('error') }
      const total = counts.INFO + counts.WARN + counts.ERROR
      const busiest = per.reduce<LogStats['busiest']>((best, b) => {
        const n = b.info + b.warn + b.error
        return n > (best?.events ?? 0) ? { t: b.t, label: b.label, events: n } : best
      }, null)
      return {
        area, range, unit: 'hour', since: per[0]?.t ?? '', until: per[per.length - 1]?.t ?? '', lines: entries.length, total, counts,
        error_share: share(counts.ERROR, total), problem_share: share(counts.ERROR + counts.WARN, total),
        buckets: per.map((b) => ({ ...b, error_share: share(b.error, b.info + b.warn + b.error) })),
        busiest, top_messages: [],
        first_time: entries[0]?.time ?? null, last_time: entries[entries.length - 1]?.time ?? null,
        first_error_line: entries.find((e) => e.level === 'ERROR')?.line ?? null,
        verdict: info?.briefing.text ?? `${area}: no data`,
        filtered: !!pred,
      }
    },
    async entries(area, q) {
      const all = mockRows(parseLog(await mockText(c, area)), area)
      return page(all, q)
    },
    async search(q) {
      const parts = await Promise.all(LOG_AREAS.map(async (a) => mockRows(parseLog(await mockText(c, a)), a)))
      return page(parts.flat(), q, true)
    },
    async fields(area) {
      const rows = mockRows(parseLog(await mockText(c, area)), area)
      const seen = new Map<string, Map<string, number>>()
      for (const e of rows) for (const [k, v] of Object.entries(e.fields)) seen.set(k, (seen.get(k) ?? new Map()).set(v, (seen.get(k)?.get(v) ?? 0) + 1))
      const fields = [...seen].map(([name, values]) => ({
        name, count: [...values.values()].reduce((s, n) => s + n, 0), distinct: values.size, numeric: [...values.keys()].every((v) => /^-?\d+(\.\d+)?$/.test(v)),
        values: [...values].filter(([v]) => v && v.length <= 60).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count })),
      })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      return { area, range: 'all', total: rows.length, fields }
    },
    async runs() { return [] }, // the demo files carry no runs
    async raw(area, q) {
      const text = await mockText(c, area)
      const lines = text ? text.replace(/\n$/, '').split('\n') : []
      const entries = parseLog(text)
      const levels = new Map(entries.map((e) => [e.line, e.level]))
      const lo = Math.max(1, q.from ?? ((q.fromTime || q.toTime) ? targetLine(entries, { from: q.fromTime, to: q.toTime }) : undefined) ?? 1)
      const hi = Math.min(lines.length, q.to ?? Infinity, lo + RAW_PAGE - 1)
      const out = []
      for (let n = lo; n <= hi; n++) out.push({ n, text: lines[n - 1], level: levels.get(n) ?? null })
      return { total: lines.length, from: lo, to: hi, lines: out }
    },
  }
}

/** Real API when the backend answers GET /health, mock files when it does not; `source` is undefined while checking. */
export function useLogsSource(): { source: LogsSource | undefined; status: BackendStatus; recheck: () => void } {
  const client = useDevClient()
  const { status, recheck } = useBackendStatus()
  const mock = useMemo(() => mockSource(client), [client])
  const source = status === 'online' ? realSource : status === 'offline' ? mock : undefined
  return { source, status, recheck }
}
