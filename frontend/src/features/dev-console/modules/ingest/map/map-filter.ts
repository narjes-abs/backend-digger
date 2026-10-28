import type { VectorMap } from '../../../../../api/dev-real'

export type TimeRange = 'all' | '24h' | '7d' | '30d'
const HOUR = 3_600_000
export const RANGE_MS: Record<Exclude<TimeRange, 'all'>, number> = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR }
export const RANGE_TEXT: Record<TimeRange, string> = { all: 'all time', '24h': 'the last 24 hours', '7d': 'the last 7 days', '30d': 'the last 30 days' }

/** True when a chunk added at `indexedAt` is inside the range. No date is inside All only. */
export function inRange(indexedAt: string | null, range: TimeRange, now: number): boolean {
  if (range === 'all') return true
  if (!indexedAt) return false
  const t = Date.parse(indexedAt)
  return Number.isFinite(t) && now - t <= RANGE_MS[range]
}

/** The map without chunks outside the range, and without the links and duplicate pairs that touched them. */
export function filterMap(map: VectorMap, range: TimeRange, now: number): VectorMap {
  if (range === 'all') return map
  const points = map.points.filter((p) => inRange(p.indexed_at, range, now))
  const ids = new Set(points.map((p) => p.id))
  const both = (l: { a: string; b: string }) => ids.has(l.a) && ids.has(l.b)
  return { ...map, points, duplicates: map.duplicates.filter(both), neighbours: map.neighbours?.filter(both) }
}

/** Status line while a range is set. */
export const filterStatus = (shown: number, total: number, range: TimeRange): string =>
  `Showing ${shown} of ${total} chunks, added in ${RANGE_TEXT[range]}`
