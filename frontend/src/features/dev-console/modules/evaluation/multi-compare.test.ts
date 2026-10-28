import { describe, expect, it } from 'vitest'
import { metricLabel } from './eval-logic'
import type { CompareManyResult, EvalRun, ManyRun } from './eval-types'
import { MAX_RUNS, canCompare, chartGroups, finishedRuns, lastN, runsForTestset, sortRuns, testsetOptions, toggleId, winnerSummary, pairParams, bestLine, runMetricsText, lineSeries, bestByGroup, hoverCard, minAcceptable, shortModel, pickWinner, runJudge } from './multi-compare'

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
  it('last N is clamped to 2-20', () => {
    const done = finishedRuns(runs)
    expect(lastN(done, 3)).toEqual(['d', 'b', 'e'])
    expect(lastN(done, 1)).toHaveLength(2)
    expect(lastN(done, 99)).toHaveLength(4)
  })
  it('toggle and compare limits', () => {
    expect(toggleId(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b'])
    const ten = Array.from({ length: MAX_RUNS }, (_, i) => String(i))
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

describe('line chart data', () => {
  const a = many('a', 0.9, { metrics: { faithfulness: 0.8, recall: 0.95 }, cost_per_question: 0.002 })
  const b = many('b', 0.7, { metrics: { faithfulness: 0.9, recall: null }, answer_model: 'mb' })
  const c = many('c', null, { metrics: { faithfulness: null, recall: null } })
  const r = { ...res([b, c, a], 'a'), best_by_metric: { faithfulness: 'b', recall: 'a' } }
  const sorted = sortRuns(r)

  it('lineSeries: one value list per run in sorted order, aligned with the chart groups', () => {
    const s = lineSeries(r, sorted)
    expect(s.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(s[0].values).toEqual([0.9, 0.8, 0.95])
    expect(s[1].values).toEqual([0.7, 0.9, null])
    expect(s[2].values).toEqual([null, null, null])
    expect(s[0].values).toHaveLength(chartGroups(r, sorted).length)
  })
  it('bestByGroup: reported best per metric, highest overall for Overall', () => {
    expect(bestByGroup(r, sorted)).toEqual({ overall: 'a', faithfulness: 'b', recall: 'a' })
  })
  it('bestByGroup: falls back to the highest value when the metric has no reported best', () => {
    expect(bestByGroup({ ...r, best_by_metric: {} }, sorted).faithfulness).toBe('b')
  })
  it('hoverCard: rows high to low, best flagged, delta in points, null values last', () => {
    const rows = hoverCard(r, sorted, 'faithfulness')
    expect(rows.map((x) => x.id)).toEqual(['b', 'a', 'c'])
    expect(rows[0]).toMatchObject({ name: 'b', model: 'mb', value: 0.9, isBest: true, deltaToBest: 0, winner: false })
    expect(rows[1]).toMatchObject({ value: 0.8, isBest: false, deltaToBest: -10, cost: 0.002, winner: true })
    expect(rows[2]).toMatchObject({ value: null, isBest: false, deltaToBest: null })
  })
  it('hoverCard: Overall group, and an unknown group gives no rows', () => {
    expect(hoverCard(r, sorted, 'overall').map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(hoverCard(r, sorted, 'nope')).toEqual([])
  })
})

describe('minAcceptable', () => {
  it('is the problem level of a metric', () => {
    expect(minAcceptable('faithfulness', [])).toBe(0.6)
    expect(minAcceptable('context_precision', [])).toBe(0.5)
  })
  it('averages the shared metrics for overall', () => {
    expect(minAcceptable('overall', ['faithfulness', 'context_precision'])).toBeCloseTo(0.55)
  })
  it('has none for an unknown metric or no metrics', () => {
    expect(minAcceptable('nope', [])).toBeNull()
    expect(minAcceptable('overall', [])).toBeNull()
  })
})

describe('shortModel', () => {
  it('drops the provider and keeps the jev selector prefix', () => {
    expect(shortModel('openai/gpt-5-mini')).toBe('gpt-5-mini')
    expect(shortModel('gpt-5-mini')).toBe('gpt-5-mini')
    expect(shortModel('jev/openai/gpt-5-mini')).toBe('jev/gpt-5-mini')
    expect(shortModel('jev')).toBe('jev')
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
  it('balanced picks the best weakest node', () => { expect(pickWinner(res([a, b]), 'balanced')).toBe('b') })
  it('top scorer picks the most metric wins, ties to the higher overall', () => {
    const d = mk('d', true, { hit_at_k: 0.97, faithfulness: 0.85 }, 0.9)
    expect(pickWinner(res([a, b, d]), 'top')).toBe('d')
  })
})

describe('runJudge', () => {
  it('shows judge mode and short judge model, abbreviated', () => {
    expect(runJudge({ judge_model: 'openai/gpt-5-mini', judge_mode: 'ragas' })).toBe('J: ragas · gpt-5-mini')
    expect(runJudge({ judge_model: 'openai/gpt-5-mini', judge_mode: 'single' })).toBe('J: sgl · gpt-5-mini')
    expect(runJudge({ judge_model: 'google/gemini-2.5-flash' })).toBe('J: gemini-2.5-flash')
    expect(runJudge({ judge_model: null })).toBe('J: none')
  })
})
