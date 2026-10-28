import type { LogEntry, LogLevel } from '../../../../api/dev-types'

export type LevelFilter = 'all' | LogLevel
export type SinceFilter = 'all' | '1h' | '6h' | '24h'

export const SINCE_HOURS: Record<Exclude<SinceFilter, 'all'>, number> = { '1h': 1, '6h': 6, '24h': 24 }

export interface EntryFilter {
  level: LevelFilter
  text: string
  since: SinceFilter
}

/** Newest first; keeps entries matching level, case-insensitive text (message) and "since" (relative to `now`). */
export function filterEntries(entries: LogEntry[], f: EntryFilter, now: string): LogEntry[] {
  const needle = f.text.trim().toLowerCase()
  const cutoff = f.since === 'all' ? -Infinity : Date.parse(now) - SINCE_HOURS[f.since] * 3_600_000
  return entries
    .filter((e) => (f.level === 'all' || e.level === f.level) && (!needle || e.message.toLowerCase().includes(needle)) && Date.parse(e.time) >= cutoff)
    .sort((a, b) => b.line - a.line)
}

/** Share of WARN and ERROR entries among all, as 0-100 with one decimal; 0 for no entries. */
export function problemShare(buckets: Array<{ info: number; warn: number; error: number }>): number {
  const total = buckets.reduce((s, b) => s + b.info + b.warn + b.error, 0)
  if (!total) return 0
  const bad = buckets.reduce((s, b) => s + b.warn + b.error, 0)
  return Math.round((bad / total) * 1000) / 10
}

export function isLevelFilter(v: string | null): v is LevelFilter {
  return v === 'all' || v === 'DEBUG' || v === 'INFO' || v === 'WARN' || v === 'ERROR'
}
export function isSinceFilter(v: string | null): v is SinceFilter {
  return v === 'all' || v === '1h' || v === '6h' || v === '24h'
}
