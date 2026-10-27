import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CompareManyResult, ManyRun } from '../evaluation/eval-types'
import type { LatestComparisonHandle } from '../evaluation/useLatestComparison'
import { StepWinner } from './StepWinner'

const run = (id: string, m: Record<string, number | null>, passes = true): ManyRun => ({ run_id: id, label: id, started_at: '', answer_model: null, judge_model: null, answer_format: 'x', testset: null, questions: 5, metrics: m, overall: 0.6, passes, bad_metrics: passes ? [] : Object.keys(m), cost_per_question: null })
const res: CompareManyResult = {
  runs: [run('a', { hit_at_k: 0.9, recall_at_k: 0.8, mrr: 0.7 }), run('b', { hit_at_k: 0.6, recall_at_k: 0.7, mrr: 0.5 })],
  shared_metrics: ['hit_at_k', 'recall_at_k', 'mrr'], best_by_metric: { hit_at_k: 'a', recall_at_k: 'a', mrr: 'a' }, winner: 'a', warnings: [],
}
const html = (stepId: string, state: LatestComparisonHandle['state']) =>
  renderToStaticMarkup(<StepWinner stepId={stepId} cmp={{ state, load: () => {} }} />)

describe('StepWinner', () => {
  it('renders nothing for a step without evaluation metrics', () => {
    expect(html('chunking', { status: 'ready', res, runs: 2 })).toBe('')
  })
  it('renders nothing while loading, on error, or when there is no suggestion', () => {
    expect(html('retrieval', { status: 'loading' })).toBe('')
    expect(html('retrieval', { status: 'error', message: 'Needs two runs.' })).toBe('')
    expect(html('agent', { status: 'ready', res, runs: 2 })).toBe('')
  })
  it('renders nothing when a phase of the step is not scored by every run', () => {
    const partial = { ...res, runs: res.runs.map((r) => ({ ...r, metrics: { faithfulness: 0.8, answer_relevancy: 0.7 } })), shared_metrics: ['faithfulness', 'answer_relevancy'] }
    expect(html('agent', { status: 'ready', res: partial, runs: 2 })).toBe('')
  })
  it('renders nothing when no run passes', () => {
    const failing = { ...res, runs: res.runs.map((r) => run(r.run_id, { hit_at_k: 0.1, recall_at_k: 0.1, mrr: 0.1 }, false)) }
    expect(html('retrieval', { status: 'ready', res: failing, runs: 2 })).toBe('')
  })
  it('shows one minimal line with the best run, no fold, no chart, no link', () => {
    const out = html('retrieval', { status: 'ready', res, runs: 2 }).replace(/<!-- -->/g, '')
    expect(out).toContain('Suggested: a · 80%')
    expect(out).toContain('pipeline-step__desc')
    expect(out).not.toMatch(/<details|role="img"|<a /)
  })
})
