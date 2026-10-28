import { describe, expect, it } from 'vitest'
import type { FeedbackRow } from '../../../../api/analytics-types'
import { mockAnswersReport } from '../../../../api/answers-mock'
import { answerHighlights, answerMetrics, bestAndWorst, sortFeedback, sortReasons } from './answers-logic'

describe('answerMetrics', () => {
  const m = answerMetrics(mockAnswersReport('7d'))
  const by = (id: string) => m.find((x) => x.id === id)
  it('builds the five tiles with how they were counted', () => {
    expect(m.map((x) => x.id)).toEqual(['pass_first', 'retried', 'partial', 'thumbs_up', 'extra_ms'])
    expect(by('pass_first')).toMatchObject({ shown: '82.0%', hint: '41 of 50 checked answers', compare: { prev: 77.3, better: 'higher', unit: 'pp' } })
    expect(by('thumbs_up')).toMatchObject({ hint: '12 ratings' })
    expect(by('extra_ms')).toMatchObject({ shown: '2.4 s', compare: { prev: 2900, better: 'lower', unit: 'ms' } })
  })
  it('has no comparison when the previous period has no data', () => {
    const a = mockAnswersReport('7d')
    const none = answerMetrics({ ...a, previous: { ...a.previous, checked: 0, retried: 0, thumbs_up: 0, thumbs_down: 0 } })
    expect(none.every((x) => x.compare === null)).toBe(true)
  })
  it('shows "-" for retry time when nothing was retried', () => {
    const a = mockAnswersReport('7d')
    expect(answerMetrics({ ...a, totals: { ...a.totals, retried: 0, avg_extra_ms: 0 } }).find((x) => x.id === 'extra_ms')).toMatchObject({ shown: '-', hint: 'no retries', compare: null })
  })
})

describe('bestAndWorst', () => {
  it('names the metric that improved most and the one that got worse most', () => {
    const { best, worst } = bestAndWorst(answerMetrics(mockAnswersReport('7d')))
    expect(best?.id).toBe('retried') // 15.9 -> 12.0, lower is better
    expect(worst?.id).toBe('partial') // 4.5 -> 6.0, lower is better
  })
  it('names nobody when nothing moved or there is nothing to compare', () => {
    const a = mockAnswersReport('7d')
    const same = answerMetrics({ ...a, previous: a.totals, previous_rates: a.rates })
    expect(bestAndWorst(same)).toEqual({})
    expect(answerHighlights(same)).toEqual([])
  })
  it('writes one highlight line with the amounts', () => {
    const [h] = answerHighlights(answerMetrics(mockAnswersReport('7d')))
    expect(h.best).toBe('Needed a retry (-3.9 pp)')
    expect(h.worst).toBe('Partial answers (+1.5 pp)')
  })
})

describe('empty current window', () => {
  it('shows "-", no delta and no ranking when only the previous window has data', () => {
    const a = mockAnswersReport('7d')
    const zero = { ...a.totals, checked: 0, pass_first: 0, retried: 0, partial: 0, thumbs_up: 0, thumbs_down: 0, avg_extra_ms: 0 }
    const m = answerMetrics({ ...a, totals: zero, rates: { pass_first_pct: 0, retried_pct: 0, partial_pct: 0, thumbs_up_pct: 0 } })
    expect(m.every((x) => x.compare === null)).toBe(true)
    expect(m.slice(0, 4).every((x) => x.shown === '-')).toBe(true)
    expect(bestAndWorst(m)).toEqual({})
  })
  it('leaves extra time out of the ranking', () => {
    const a = mockAnswersReport('7d')
    const { best, worst } = bestAndWorst(answerMetrics({ ...a, previous: { ...a.previous, avg_extra_ms: 100000 } }))
    expect(best?.id).not.toBe('extra_ms')
    expect(worst?.id).not.toBe('extra_ms')
  })
})

describe('sortFeedback', () => {
  const row = (id: string, rating: 'up' | 'down', at: string): FeedbackRow => ({ message_id: id, created_at: at, rating, question: '', headline: '', check_status: 'pass', reasons: [], apis: [], log: { area: 'agent' } })
  it('puts thumbs down first, newest first inside each group, without changing the input', () => {
    const rows = [row('u-old', 'up', '2026-10-01T00:00:00Z'), row('d-old', 'down', '2026-10-02T00:00:00Z'), row('u-new', 'up', '2026-10-05T00:00:00Z'), row('d-new', 'down', '2026-10-04T00:00:00Z')]
    expect(sortFeedback(rows).map((r) => r.message_id)).toEqual(['d-new', 'd-old', 'u-new', 'u-old'])
    expect(rows[0].message_id).toBe('u-old')
  })
})

describe('sortReasons', () => {
  it('biggest count first, ties by name', () => {
    expect(sortReasons([{ reason: 'b', count: 1 }, { reason: 'a', count: 1 }, { reason: 'c', count: 5 }]).map((r) => r.reason)).toEqual(['c', 'a', 'b'])
  })
})
