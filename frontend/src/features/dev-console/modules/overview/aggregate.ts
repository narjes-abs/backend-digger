import type { ReportsData } from '../../../../api/dev-types'
import { bucketLabel } from '../../../../api/dev-logic'
import { formatMs as formatMsShared, formatPercent } from '../../../../api/format'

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

/** The usage series with bucket labels in the viewer's local time (the server labels are UTC): hours when buckets are an hour apart, else days. */
export function localUsagePoints(points: ReportsData['usage']['points']): ReportsData['usage']['points'] {
  const hourly = points.length > 1 && Date.parse(points[1].t) - Date.parse(points[0].t) <= 3_600_000
  return points.map((p) => ({ ...p, label: bucketLabel(p.t, hourly ? 'hour' : 'day') }))
}

/** Missing APIs first (most asked first), then existing APIs (most asked first). */
export function sortGaps<T extends { exists: boolean; asked: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(a.exists) - Number(b.exists) || b.asked - a.asked)
}

/** 850 ms or 3.4 s; "-" when unknown. */
export function formatMs(ms: number | null | undefined): string {
  return formatMsShared(ms, '-')
}

/** Percent with one decimal ("79.7%"); "-" when unknown. */
export function formatPct(p: number | null | undefined): string {
  return formatPercent(p)
}
