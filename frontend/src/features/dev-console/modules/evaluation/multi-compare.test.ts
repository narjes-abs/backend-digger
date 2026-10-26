import { describe, expect, it } from 'vitest'
import { metricLabel } from './eval-logic'
import type { CompareManyResult, EvalRun, ManyRun } from './eval-types'
import { canCompare, chartGroups, finishedRuns, lastN, runsForTestset, sortRuns, testsetOptions, toggleId, winnerSummary, pairParams, bestLine, runMetricsText } from './multi-compare'

const run = (id: string, at: string, over: Partial<EvalRun> = {}): EvalRun => ({
  run_id: id, label: id, started_at: at, status: 'done', testset: 'ts1', config: { answerer: 'simple_rag', modes: [], k: 8, groups: [] }, ...over,
})
const many = (id: string, overall: number | null, over: Partial<ManyRun> = {}): ManyRun => ({
  run_id: id, label: id, started_at: '', answer_model: 'm', judge_model: 'j', answer_format: '', testset: 'ts1', questions: 10,
  metrics: { faithfulness: overall, recall: overall }, overall, passes: true, bad_metrics: [], cost_per_question: 0.01, ...over,
})
const res = (runs: ManyRun[], winner: string | null): CompareManyResult => ({ runs, shared_metrics: ['faithfulness', 'recall'], best_by_metric: {}, winner, warnings: [] })

describe('run selection', () => {
  const runs = [run('a', '2026-01-01'), run('b', '2026-01-03'), run('c', '2026-01-02', { status: 'running' }), run('d', '2026-01-04', { testset: 'ts2' }), run('e', '2026-01-02')]
  it('hides unfinished runs, newest first', () => { expect(finishedRuns(runs).map((r) => r.run_id)).toEqual(['d', 'b', 'e', 'a']) })
  it('test sets: newest run first; filter by test set', () => {
    const done = finishedRuns(runs)
    expect(testsetOptions(done)).toEqual(['ts2', 'ts1'])
    expect(runsForTestset(done, 'ts1').map((r) => r.run_id)).toEqual(['b', 'e', 'a'])
    expect(runsForTestset(done, '')).toHaveLength(4)
  })
  it('last N is clamped to 2-10', () => {
    const done = finishedRuns(runs)
    expect(lastN(done, 3)).toEqual(['d', 'b', 'e'])
    expect(lastN(done, 1)).toHaveLength(2)
    expect(lastN(done, 99)).toHaveLength(4)
  })
  it('toggle and compare limits', () => {
    expect(toggleId(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b'])
    const ten = Array.from({ length: 10 }, (_, i) => String(i))
    expect(toggleId(ten, 'x')).toEqual(ten)
    expect(canCompare(['a'])).toBe(false)
    expect(canCompare(['a', 'b'])).toBe(true)
    expect(canCompare(ten)).toBe(true)
    expect(canCompare([...ten, 'x'])).toBe(false)
  })
})

describe('result shaping', () => {
  const r = res([many('low', 0.6), many('top', 0.7, { passes: false }), many('win', 0.8), many('na', null)], 'win')
  it('sorts the winner first, then overall desc, unscored last', () => {
    expect(sortRuns(r).map((x) => x.run_id)).toEqual(['win', 'top', 'low', 'na'])
    expect(sortRuns(res([many('a', 0.5), many('b', 0.9)], null)).map((x) => x.run_id)).toEqual(['b', 'a'])
  })
  it('winner summary', () => { expect(winnerSummary(r)).toMatchObject({ winner: { run_id: 'win' }, closest: null }) })
  it('no winner: closest is the highest overall', () => {
    const s = winnerSummary(res([many('a', 0.5, { passes: false }), many('b', 0.7, { passes: false })], null))
    expect(s.winner).toBeNull()
    expect(s.closest?.run_id).toBe('b')
  })
  it('chart data: Overall first, then shared metrics, one value per run in order', () => {
    const g = chartGroups(r)
    expect(g.map((x) => x.key)).toEqual(['overall', 'faithfulness', 'recall'])
    expect(g[0].values).toEqual([0.8, 0.7, 0.6, null])
    expect(g[1].label).toBe(metricLabel('faithfulness'))
  })
})

describe('pair link', () => {
  const rs = [{ run_id: 'old', started_at: '2026-01-01' }, { run_id: 'new', started_at: '2026-01-05' }]
  it('A is the older run, B the newer, regardless of selection order', () => {
    expect(pairParams(['new', 'old'], rs)).toEqual({ a: 'old', b: 'new' })
    expect(pairParams(['old', 'new'], rs)).toEqual({ a: 'old', b: 'new' })
  })
  it('only exactly two ids', () => { expect(pairParams(['old'], rs)).toBeNull(); expect(pairParams(['old', 'new', 'x'], rs)).toBeNull() })
})

describe('best line and run hover text', () => {
  const rs = [many('a', 0.7), many('b', 0.9)]
  it('names the winner with its overall', () => { expect(bestLine(res(rs, 'b'))).toBe('Best: b · 90%') })
  it('names the closest run when none passes', () => { expect(bestLine(res(rs, null))).toBe('No run passes all metrics. Closest: b · 90%') })
  it('lists every shared metric of a run', () => { expect(runMetricsText(rs[0], ['faithfulness', 'recall'])).toBe(`a (m): Overall 70%, ${metricLabel('faithfulness')} 70%, ${metricLabel('recall')} 70%`) })
})
