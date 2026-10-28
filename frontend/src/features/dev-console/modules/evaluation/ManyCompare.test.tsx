import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { CompareManyResult, ManyRun } from './eval-types'
import { ManyResult } from './ManyCompare'

let seq = 0
const run = (label: string, m: Record<string, number>, over: Partial<ManyRun> = {}): ManyRun => {
  seq += 1
  return { run_id: `r${seq}`, label, started_at: '', answer_model: 'm', judge_model: 'j', answer_format: 'x', testset: 'set', questions: 20, metrics: m, overall: 0.1, passes: false, bad_metrics: ['x'], cost_per_question: 0.01, ...over }
}
const res = (runs: ManyRun[]): CompareManyResult => ({ runs, shared_metrics: [], best_by_metric: {}, winner: null, warnings: [] })
const html = (runs: ManyRun[], onDrop?: (id: string) => void) => renderToStaticMarkup(<MemoryRouter><ManyResult r={res(runs)} onDrop={onDrop} /></MemoryRouter>)
const RET = { hit_at_k: 0.9, recall_at_k: 0.85, mrr: 0.8 }

describe('ManyResult follows the compare rules, not the backend numbers', () => {
  it('3+ shared metrics: radar boxes, "Winner on N metrics" and "Overall over N metrics"', () => {
    const out = html([run('a', RET), run('b', { hit_at_k: 0.7, recall_at_k: 0.7, mrr: 0.7 })])
    expect(out).toContain('Winner on 3 metrics')
    expect(out).toContain('Overall over 3 metrics')
    expect(out).toContain('class="chart-radar"')
    expect(out).toContain('🏆 a')
  })
  it('2 shared metrics: a line chart; 1: a table; none: no winner and each run\'s own values', () => {
    expect(html([run('a', { hit_at_k: 0.9, mrr: 0.8 }), run('b', { hit_at_k: 0.7, mrr: 0.7 })])).toContain('chart__lines')
    const one = html([run('a', { hit_at_k: 0.9 }), run('b', { hit_at_k: 0.7 })])
    expect(one).toContain('chart-values')
    expect(one).toContain('Winner on 1 metric')
    const none = html([run('a', { hit_at_k: 0.9 }), run('b', { faithfulness: 0.7 })])
    expect(none).toContain('No winner')
    expect(none).toContain('share no metric')
  })
  it('offers to compare without the run that shrinks the shared pool', () => {
    const out = html([run('a', RET), run('b', RET), run('old', { hit_at_k: 0.9 })], () => {})
    expect(out).toContain('Compare without old (+2 metrics)')
    expect(out).toContain('not comparable: missing')
    expect(html([run('a', RET), run('b', RET), run('old', { hit_at_k: 0.9 })])).not.toContain('Compare without')
  })
  it('warns on different judges and few questions, and shows lower-is-better numbers apart', () => {
    const out = html([run('a', { ...RET, avg_calls: 3 }, { questions: 4 }), run('b', { ...RET, avg_calls: 1 }, { judge_model: 'k' })])
    expect(out).toContain('Different judge models')
    expect(out).toContain('Fewer than 10 questions')
    expect(out).toContain('Not part of overall')
  })
  it('rounds the lower-is-better number to one decimal (the API sends e.g. 1.8462)', () => {
    const out = html([run('a', { ...RET, avg_calls: 1.8462 }), run('b', { ...RET, avg_calls: 1.2692 })])
    expect(out).toContain('avg tool calls 1.8')
    expect(out).not.toContain('1.8462')
  })
})
