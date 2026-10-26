// Offline samples for the answer-check views (shapes: AnswersSlice and the four new overview KPIs). Used only when the backend is not reachable.
import type { AnswersSlice, AnswerTotals, AnswerRates } from './analytics-types'
import type { Kpi, LogRef } from './dev-types'

const agentLog: LogRef = { area: 'agent' }

export const MOCK_ANSWER_KPIS: Kpi[] = [
  { id: 'first_try_pass', label: 'Passed first try', value: '82.0%', raw: 82, hint: '41 of 50 checked answers', module: 'reports', log: agentLog, compare: { prev: 76.5, better: 'higher', unit: 'pp' } },
  { id: 'retried', label: 'Needed a retry', value: '12.0%', raw: 12, hint: '6 of 50 checked answers', module: 'reports', log: agentLog, compare: { prev: 16, better: 'lower', unit: 'pp' } },
  { id: 'partial', label: 'Partial answers', value: '6.0%', raw: 6, hint: '3 of 50 checked answers', module: 'reports', log: agentLog, compare: { prev: 4.5, better: 'lower', unit: 'pp' } },
  { id: 'thumbs_up', label: 'Helpful (thumbs up)', value: '75.0%', raw: 75, hint: '12 ratings', module: 'reports', log: agentLog, compare: { prev: 75, better: 'higher', unit: 'pp' } },
]

/** The sample KPIs appended to a mock overview, unless it already has them. */
export function withAnswerKpis(kpis: Kpi[]): Kpi[] {
  const have = new Set(kpis.map((k) => k.id))
  return [...kpis, ...MOCK_ANSWER_KPIS.filter((k) => !have.has(k.id))]
}

const totals: AnswerTotals = { turns: 58, checked: 50, pass_first: 41, retried: 6, partial: 3, skipped: 8, thumbs_up: 9, thumbs_down: 3, avg_extra_ms: 2400 }
const previous: AnswerTotals = { turns: 52, checked: 44, pass_first: 34, retried: 7, partial: 2, skipped: 8, thumbs_up: 6, thumbs_down: 2, avg_extra_ms: 2900 }
const rates: AnswerRates = { pass_first_pct: 82, retried_pct: 12, partial_pct: 6, thumbs_up_pct: 75 }
const previousRates: AnswerRates = { pass_first_pct: 77.3, retried_pct: 15.9, partial_pct: 4.5, thumbs_up_pct: 75 }

export function mockAnswersReport(range: string): AnswersSlice {
  const days = ['Oct 14', 'Oct 15', 'Oct 16', 'Oct 17', 'Oct 18', 'Oct 19', 'Oct 20']
  const rows = [[6, 1, 0, 1], [5, 1, 1, 1], [7, 0, 0, 2], [6, 1, 1, 1], [5, 1, 0, 1], [6, 1, 1, 1], [6, 1, 0, 1]]
  return {
    range, totals, previous, rates, previous_rates: previousRates,
    points: days.map((label, i) => {
      const [pass_first, retried, partial, skipped] = rows[i]
      return { label, turns: pass_first + retried + partial + skipped, pass_first, retried, partial, skipped }
    }),
    reasons: [
      { reason: 'unknown_api', phase: 'generation', count: 4, log: agentLog },
      { reason: 'path_not_in_results', phase: 'generation', count: 3, log: agentLog },
      { reason: 'weak_results', phase: 'retrieval', count: 2, log: agentLog },
    ],
    feedback: [
      { message_id: 'mock-1', created_at: '2026-10-18T09:12:00Z', rating: 'up', question: 'How do I create an order?', headline: 'Create an order with POST /v2/orders', check_status: 'pass', reasons: [], apis: ['POST /v2/orders'], log: agentLog },
      { message_id: 'mock-2', created_at: '2026-10-19T14:40:00Z', rating: 'down', comment: 'It named a path that does not exist.', question: 'Which API refunds a saved card?', headline: 'Refund through POST /v2/refunds', check_status: 'partial', reasons: ['unknown_api'], apis: ['POST /v2/refunds'], log: agentLog },
      { message_id: 'mock-3', created_at: '2026-10-20T08:05:00Z', rating: 'down', question: 'Which header does a payment need?', headline: 'Payments need an idempotency header', check_status: 'retried', reasons: ['path_not_in_results'], apis: ['POST /v2/payments'], log: agentLog },
    ],
  }
}
