import type { ReportsData, TimeRange } from '../../../../api/dev-types'

export const RANGES: Array<{ id: TimeRange; label: string }> = [
  { id: '24h', label: 'Last 24 hours' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
]

export function isRange(v: string | null): v is TimeRange {
  return v === '24h' || v === '7d' || v === '30d'
}

/** Cost per question in dollars (0 for no questions). */
export function costPerQuestion(totals: { questions: number; cost: number }): number {
  return totals.questions ? totals.cost / totals.questions : 0
}

export function formatMoney(n: number, digits = 2): string {
  return `$${n.toFixed(digits)}`
}

/** Busiest bucket of a usage series, or undefined when empty. */
export function busiestPoint(points: ReportsData['usage']['points']): ReportsData['usage']['points'][number] | undefined {
  return points.reduce<ReportsData['usage']['points'][number] | undefined>((best, p) => (!best || p.questions > best.questions ? p : best), undefined)
}

/** Missing APIs first (most asked first), then existing APIs (most asked first). */
export function sortGaps<T extends { exists: boolean; asked: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(a.exists) - Number(b.exists) || b.asked - a.asked)
}

/** Sources sorted oldest first. */
export function sortByAge<T extends { age_days: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.age_days - a.age_days)
}

export function formatAge(days: number): string {
  if (days < 1) return 'today'
  const d = Math.floor(days)
  return d === 1 ? '1 day' : `${d} days`
}

/** 850 ms or 3.4 s; "-" when unknown. */
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '-'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

/** Percent with one decimal ("79.7%"); "-" when unknown. */
export function formatPct(p: number | null | undefined): string {
  return p === null || p === undefined ? '-' : `${p.toFixed(1)}%`
}
