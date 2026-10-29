import { describe, expect, it } from 'vitest'
import { deltaDirection, pickWinner, resultFor, winnerIn, deltaOf, formatFlipped, formatMetricDelta, groupCompare, pairWinnerLabel, verdictLine, winnerOf } from './compare-engine'
import type { CompareManyResult, CompareMetric, ManyRun } from './eval-types'

let seq = 0
function run(label: string, metrics: Record<string, number | null>, over: Partial<ManyRun> = {}): ManyRun {
  seq += 1
  return { run_id: `r${seq}`, label, started_at: '2026-01-01T00:00:00Z', answer_model: 'm', judge_model: 'judge-a', answer_format: 'structured-v1', testset: 'set-1', questions: 20, metrics, overall: null, passes: true, bad_metrics: [], cost_per_question: 0.01, ...over }
}

describe('delta, winner, verdict', () => {
  it('direction', () => {
    expect(deltaDirection(0.1)).toBe('good')
    expect(deltaDirection(-0.1)).toBe('bad')
    expect(deltaDirection(0.001)).toBe('tie')
    expect(deltaDirection(null)).toBe('tie')
    expect(deltaDirection(0.5, true)).toBe('bad')
    expect(deltaDirection(-5, true)).toBe('good')
  })
  it('format and compute delta', () => {
    expect(formatMetricDelta(0.123)).toBe('+0.12')
    expect(formatMetricDelta(-0.05)).toBe('-0.05')
    expect(formatMetricDelta(0.001)).toBe('0.00')
    expect(formatMetricDelta(null)).toBe('–')
    expect(deltaOf(0.5, 0.75)).toBe(0.25)
    expect(deltaOf(null, 0.75)).toBeNull()
  })
  const m = (better: CompareMetric['better'], a: number | null, b: number | null, group = 'ragas'): CompareMetric => ({ group, name: 'faithfulness', a, b, delta: deltaOf(a, b), better })
  it('winner uses backend value, else delta', () => {
    expect(winnerOf(m('a', 0.5, 0.9))).toBe('a')
    expect(winnerOf(m(null, 0.5, 0.9))).toBe('b')
    expect(winnerOf(m(null, 0.5, 0.5))).toBe('tie')
    expect(winnerOf(m(null, null, 0.5))).toBeNull()
    expect(pairWinnerLabel('b', 'base', 'hybrid')).toBe('hybrid wins')
  })
  it('verdict: backend text first, else a count', () => {
    expect(verdictLine([], 'A', 'B', ' B is better ')).toBe('B is better')
    expect(verdictLine([m('b', 0.5, 0.9), m('b', 0.5, 0.9), m('a', 0.9, 0.5)], 'A', 'B')).toBe('B is better on 2 of 3 metrics.')
    expect(verdictLine([m('a', 1, 0), m('b', 0, 1)], 'A', 'B')).toContain('level')
    expect(verdictLine([], 'A', 'B')).toBe('No metric could be compared.')
  })
  it('groups in order', () => {
    expect(groupCompare([m('a', 1, 0, 'ragas'), m('a', 1, 0, 'retrieval')]).map((g) => g.group)).toEqual(['retrieval', 'ragas'])
  })
  it('flipped formatting', () => {
    const f = formatFlipped({ question_id: 'q1', metric: 'faithfulness', a: 0.6, b: 0.9 }, { q1: 'How to refund?' })
    expect(f.text).toBe('How to refund? - faithfulness: 0.60 → 0.90 (improved)')
    expect(f.direction).toBe('good')
    expect(formatFlipped({ question_id: 'q2', metric: 'mrr', a: 1, b: null }).text).toBe('q2 - MRR: 1.00 → – (not comparable)')
    expect(formatFlipped({ question_id: 'q2', metric: 'mrr', a: 1, b: 0 }).direction).toBe('bad')
  })
})

describe('resultFor and winnerIn', () => {
  const a = run('a', { hit_at_k: 0.9, faithfulness: 0.4 })
  const b = run('b', { hit_at_k: 0.7, faithfulness: 0.8 })
  it('rescores runs over the axes: overall, bad metrics, gate, best per metric, winner', () => {
    const r = resultFor({ runs: [a, b], warnings: [] }, ['hit_at_k'])
    expect(r.runs.map((x) => [x.run_id, x.overall, x.passes])).toEqual([[a.run_id, 0.9, true], [b.run_id, 0.7, true]])
    expect(r.best_by_metric).toEqual({ hit_at_k: a.run_id })
    expect(r.winner).toBe(a.run_id)
    expect(resultFor({ runs: [a, b], warnings: [] }, ['hit_at_k', 'faithfulness']).runs[0].bad_metrics).toEqual(['faithfulness'])
  })
  it('ignores the backend overall and gate', () => {
    const r = resultFor({ runs: [{ ...a, overall: 0.1, passes: false }, b], warnings: [] }, ['hit_at_k'])
    expect(r.runs[0]).toMatchObject({ overall: 0.9, passes: true })
  })
  it('top = best overall among passing runs, none for no axes or when nothing passes', () => {
    expect(winnerIn([a, b], ['hit_at_k', 'faithfulness'], 'top')).toBe(b.run_id) // a fails faithfulness
    expect(winnerIn([a, b], [], 'top')).toBeNull()
    expect(winnerIn([a], ['faithfulness'], 'balanced')).toBeNull()
  })
})

describe('pickWinner', () => {
  const mk = (id: string, passes: boolean, m: Record<string, number>, overall: number): ManyRun => ({ run_id: id, label: id, started_at: '', answer_model: null, judge_model: null, answer_format: 'x', testset: null, questions: 1, metrics: m, overall, passes, bad_metrics: [], cost_per_question: null })
  const res = (runs: ManyRun[]): CompareManyResult => ({ runs, shared_metrics: ['hit_at_k', 'faithfulness'], best_by_metric: {}, winner: null, warnings: [] })
  const a = mk('a', true, { hit_at_k: 0.95, faithfulness: 0.65 }, 0.8)   // wins 1 metric, weakest 65
  const b = mk('b', true, { hit_at_k: 0.8, faithfulness: 0.8 }, 0.8)     // wins 1 metric, weakest 80
  const c = mk('c', false, { hit_at_k: 0.99, faithfulness: 0.99 }, 0.99) // fails the gate
  it('ignores runs that fail the gate', () => { expect(pickWinner(res([c, a, b]), 'top')).not.toBe('c') })
  it('has no winner when nobody passes', () => { expect(pickWinner(res([c]), 'balanced')).toBeNull() })
  it('balanced picks the smallest spread, not the highest mean', () => {
    const wide = mk('wide', true, { hit_at_k: 1, faithfulness: 0.7 }, 0.85)   // spread 30 pts, highest overall
    const tight = mk('tight', true, { hit_at_k: 0.78, faithfulness: 0.8 }, 0.79) // spread 2 pts
    expect(pickWinner(res([wide, tight]), 'balanced')).toBe('tight')
    expect(pickWinner(res([wide, tight]), 'top')).toBe('wide')
    expect(pickWinner(res([a, b]), 'balanced')).toBe('b')
  })
  it('top scorer picks the most metric wins, ties to the higher overall', () => {
    const d = mk('d', true, { hit_at_k: 0.97, faithfulness: 0.85 }, 0.9)
    expect(pickWinner(res([a, b, d]), 'top')).toBe('d')
  })
})
