import type { AnswersSlice, FeedbackRow } from '../../../../api/analytics-types'
import type { KpiCompare } from '../../../../api/dev-types'
import type { Highlight } from '../../../../api/analytics-types'
import { deltaOf } from '../../components/delta-logic'

export type AnswerMetricId = 'pass_first' | 'retried' | 'partial' | 'thumbs_up' | 'extra_ms'

export interface AnswerMetric {
  id: AnswerMetricId
  label: string
  /** the number shown, in the unit of `compare.unit` */
  value: number
  /** how it is written, "82.0%" or "2.4 s" */
  shown: string
  /** how many it was counted from, "41 of 50 checked answers" */
  hint: string
  /** null when the previous period has nothing to compare with */
  compare: KpiCompare | null
}

function pct(n: number): string {
  return `${n.toFixed(1)}%`
}
function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

/** The five summary numbers of the Answer check tab, each with its previous-period value when there is one. */
export function answerMetrics(a: Pick<AnswersSlice, 'totals' | 'previous' | 'rates' | 'previous_rates'>): AnswerMetric[] {
  const t = a.totals
  const p = a.previous
  const ratings = t.thumbs_up + t.thumbs_down
  const prevRatings = p.thumbs_up + p.thumbs_down
  const checked = (n: number) => `${n} of ${t.checked} checked answers`
  const rate = (id: AnswerMetricId, label: string, value: number, prev: number, count: number, better: KpiCompare['better'], curHasData: boolean, prevHasData: boolean, hint = checked(count)): AnswerMetric =>
    ({ id, label, value, shown: curHasData ? pct(value) : '-', hint: curHasData ? hint : 'no data in this range', compare: curHasData && prevHasData ? { prev, better, unit: 'pp' } : null })
  return [
    rate('pass_first', 'Passed first try', a.rates.pass_first_pct, a.previous_rates.pass_first_pct, t.pass_first, 'higher', t.checked > 0, p.checked > 0),
    rate('retried', 'Needed a retry', a.rates.retried_pct, a.previous_rates.retried_pct, t.retried, 'lower', t.checked > 0, p.checked > 0),
    rate('partial', 'Partial answers', a.rates.partial_pct, a.previous_rates.partial_pct, t.partial, 'lower', t.checked > 0, p.checked > 0),
    rate('thumbs_up', 'Helpful (thumbs up)', a.rates.thumbs_up_pct, a.previous_rates.thumbs_up_pct, t.thumbs_up, 'higher', ratings > 0, prevRatings > 0, `${ratings} rating${ratings === 1 ? '' : 's'}`),
    {
      id: 'extra_ms', label: 'Extra time of retries', value: t.avg_extra_ms, shown: t.retried > 0 ? seconds(t.avg_extra_ms) : '-',
      hint: t.retried > 0 ? `average over ${t.retried} retried answer${t.retried === 1 ? '' : 's'}` : 'no retries',
      compare: t.retried > 0 && p.retried > 0 ? { prev: p.avg_extra_ms, better: 'lower', unit: 'ms' } : null,
    },
  ]
}

/** Size of the move in the good direction, relative to the previous value (negative = got worse); null without a comparison. */
export function movement(m: AnswerMetric): number | null {
  if (!m.compare) return null
  const d = deltaOf(m.value, m.compare)
  if (d.tone === 'tie') return 0
  const rel = Math.abs(m.value - m.compare.prev) / Math.max(Math.abs(m.compare.prev), 1)
  return d.tone === 'good' ? rel : -rel
}

/** The metric that improved most and the one that got worse most (undefined when none moved that way). */
export function bestAndWorst(metrics: AnswerMetric[]): { best?: AnswerMetric; worst?: AnswerMetric } {
  let best: AnswerMetric | undefined
  let worst: AnswerMetric | undefined
  let bestV = 0
  let worstV = 0
  for (const m of metrics) {
    if (m.id === 'extra_ms') continue // a cost, not quality
    const v = movement(m)
    if (v === null) continue
    if (v > bestV) { best = m; bestV = v }
    if (v < worstV) { worst = m; worstV = v }
  }
  return { best, worst }
}

/** Best and worst as the sentence pair the Highlights component shows. */
export function answerHighlights(metrics: AnswerMetric[]): Highlight[] {
  const { best, worst } = bestAndWorst(metrics)
  const line = (m: AnswerMetric | undefined, none: string) => {
    if (!m || !m.compare) return none
    const d = deltaOf(m.value, m.compare)
    return `${m.label} (${d.text})`
  }
  if (!best && !worst) return []
  return [{ metric: 'Change against the previous period', best: line(best, 'nothing improved'), worst: line(worst, 'nothing got worse') }]
}

/** Thumbs-down first, then thumbs-up; newest first inside each group. */
export function sortFeedback(rows: FeedbackRow[]): FeedbackRow[] {
  return [...rows].sort((a, b) => Number(b.rating === 'down') - Number(a.rating === 'down') || Date.parse(b.created_at) - Date.parse(a.created_at))
}

/** Reasons sorted by count, biggest first. */
export function sortReasons<T extends { reason: string; count: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
}
