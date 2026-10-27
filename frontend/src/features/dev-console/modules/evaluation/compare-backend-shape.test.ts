import { describe, expect, it } from 'vitest'
import { evaluateCompare } from './compare-rules'
import { withOwnMetrics } from './eval-api'
import type { CompareManyResult, ManyRun } from './eval-types'

/** Shaped like POST /eval/compare-many: `metrics` = shared metrics only, `own_metrics` = every value of the run. */
const ALL = { hit_at_k: 1, recall_at_k: 0.92, mrr: 0.88, faithfulness: 0.9, answer_relevancy: 0.85, context_precision: 0.8, context_recall: 0.9 }
function apiRun(id: string, label: string, own: Record<string, number>, shared: string[]): ManyRun {
  return {
    run_id: id, label, started_at: '2026-01-01T00:00:00Z', answer_model: 'm', judge_model: 'judge-a', answer_format: 'free-text', testset: 'set-1', questions: 26,
    metrics: Object.fromEntries(shared.map((m) => [m, own[m]])), own_metrics: own, overall: 0.9, passes: true, bad_metrics: [], cost_per_question: 0.01,
  }
}
const full = apiRun('full', 'full run', ALL, ['hit_at_k'])
const two = apiRun('two', 'two metrics', { hit_at_k: 1, mrr: 0.9 }, ['hit_at_k'])
const one = apiRun('one', 'one metric', { hit_at_k: 1 }, ['hit_at_k'])
const res = (runs: ManyRun[], shared: string[]): CompareManyResult => ({ runs, shared_metrics: shared, best_by_metric: {}, winner: null, warnings: [] })

describe('compare against the backend response shape', () => {
  it('withOwnMetrics swaps in each run own values and keeps the rest', () => {
    const out = withOwnMetrics(res([full, two, one], ['hit_at_k']))
    expect(Object.keys(out.runs[0].metrics)).toHaveLength(7)
    expect(out.runs[2].metrics).toEqual({ hit_at_k: 1 })
    expect(out.shared_metrics).toEqual(['hit_at_k'])
  })
  it('an older backend without own_metrics is left as it is', () => {
    const old = { ...full, own_metrics: undefined }
    expect(withOwnMetrics(res([old, one], ['hit_at_k'])).runs[0]).toBe(old)
  })

  it('(a) the raw API shape cannot suggest anything; with own values it suggests "Compare without" the shortest run', () => {
    const raw = evaluateCompare(res([full, two, one], ['hit_at_k']).runs)
    expect(raw.suggestion).toBeNull() // why the backend response must go through withOwnMetrics
    const o = evaluateCompare(withOwnMetrics(res([full, two, one], ['hit_at_k'])).runs)
    expect(o.shared).toEqual(['hit_at_k'])
    expect(o.suggestion).toMatchObject({ runId: 'one', runName: 'one metric', gain: 1, text: 'Compare without one metric (+1 metric)' })
    expect(o.notComparable.one).toMatch(/^not comparable: missing /)
    expect(o.dropped.map((d) => d.metric)).toContain('mrr')
    expect(o.notes.some((n) => n.includes('left out for every run'))).toBe(true)
  })
  it('(a) after "Compare without one": 2 shared metrics, a line chart, no suggestion', () => {
    const o = evaluateCompare(withOwnMetrics(res([full, two], ['hit_at_k', 'mrr'])).runs)
    expect(o.shared).toEqual(['hit_at_k', 'mrr'])
    expect([o.chart, o.ladder, o.suggestion]).toEqual(['line', 'small', null])
    expect(o.winner?.run_id).toBeTruthy()
    expect(o.overallLabel).toBe('Overall over 2 metrics')
  })
  it('(b) 1 shared metric: compact table, winner over that metric, label in the singular', () => {
    const o = evaluateCompare(withOwnMetrics(res([full, one], ['hit_at_k'])).runs)
    expect([o.chart, o.axes, o.overallLabel, o.winnerLabel]).toEqual(['table', ['hit_at_k'], 'Overall over 1 metric', 'Winner on 1 metric'])
    expect(o.suggestion).toBeNull() // only 2 runs: nothing to drop
    expect(o.winner).not.toBeNull()
  })
  it('(b) 2 runs with no shared metric: no chart, no winner, own metrics listed', () => {
    const a = apiRun('a', 'a', { hit_at_k: 1 }, [])
    const b = apiRun('b', 'b', { faithfulness: 0.8 }, [])
    const o = evaluateCompare(withOwnMetrics(res([a, b], [])).runs)
    expect([o.axes, o.winner, o.ladder]).toEqual([[], null, 'empty'])
    expect(o.own).toEqual({ a: ['hit_at_k'], b: ['faithfulness'] })
  })
  it('avg_calls (lower is better) from own_metrics is shown apart, never in overall', () => {
    const agent = apiRun('agent', 'agent', { hit_at_k: 1, mrr: 0.9, avg_calls: 2 }, ['hit_at_k', 'mrr'])
    const rag = apiRun('rag', 'rag', { hit_at_k: 1, mrr: 0.8 }, ['hit_at_k', 'mrr'])
    const o = evaluateCompare(withOwnMetrics(res([agent, rag], ['hit_at_k', 'mrr'])).runs)
    expect(o.axes).toEqual(['hit_at_k', 'mrr'])
    expect(o.separate.agent).toEqual([{ metric: 'avg_calls', value: 2 }])
    expect(o.separate.rag).toEqual([])
  })
})
