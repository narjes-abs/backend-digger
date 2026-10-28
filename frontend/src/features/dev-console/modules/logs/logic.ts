import type { LogStats, RealLogArea } from '../../../../api/dev-real'
import { SINCE_HOURS, type SinceFilter } from './filter'

export const RAW_PAGE = 2000

/** ISO start of the "since" window relative to `now`; undefined for the whole file. */
export function sinceIso(since: SinceFilter, now: Date): string | undefined {
  return since === 'all' ? undefined : new Date(now.getTime() - SINCE_HOURS[since] * 3_600_000).toISOString()
}

export interface BestAreas { mostErrors?: RealLogArea; highestShare?: RealLogArea; busiest?: RealLogArea }

/** Which area leads per metric (analytics principle: name the best/worst). A metric where every area is 0 or tied has no leader. */
export function bestAreas(all: LogStats[]): BestAreas {
  const lead = (value: (s: LogStats) => number): RealLogArea | undefined => {
    const top = Math.max(0, ...all.map(value))
    if (top <= 0) return undefined
    const leaders = all.filter((s) => value(s) === top)
    return leaders.length === 1 ? leaders[0].area : undefined
  }
  return { mostErrors: lead((s) => s.counts.ERROR), highestShare: lead((s) => s.error_share), busiest: lead((s) => s.total) }
}

/** Area opened first: the one with most errors, else the first. */
export function defaultArea(all: LogStats[]): RealLogArea | undefined {
  const worst = [...all].sort((a, b) => b.counts.ERROR - a.counts.ERROR)[0]
  return worst && worst.counts.ERROR > 0 ? worst.area : all[0]?.area
}

/** First line of a window of `size` lines that contains `target` with some context above it. */
export function rawWindowStart(target: number, total: number, size = RAW_PAGE, before = 300): number {
  const start = Math.max(1, target - before)
  return Math.max(1, Math.min(start, total - size + 1))
}

/** First line of the last `size` lines. */
export function tailStart(total: number, size = RAW_PAGE): number {
  return Math.max(1, total - size + 1)
}

export function formatShare(n: number): string {
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`
}
