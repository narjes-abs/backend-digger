import { describe, expect, it } from 'vitest'
import { chartFor, evaluateCompare, overallLabel, overallOver, planPhases, rankRuns, resultFor, sharedPool, suggestDrop, usableMetrics, winnerIn, winnerLabel } from './compare-rules'
import type { ManyRun } from './eval-types'

let seq = 0
function run(label: string, metrics: Record<string, number | null>, over: Partial<ManyRun> = {}): ManyRun {
  seq += 1
  return { run_id: `r${seq}`, label, started_at: '2026-01-01T00:00:00Z', answer_model: 'm', judge_model: 'judge-a', answer_format: 'structured-v1', testset: 'set-1', questions: 20, metrics, overall: null, passes: true, bad_metrics: [], cost_per_question: 0.01, ...over }
}
const RET = { hit_at_k: 0.9, recall_at_k: 0.9, mrr: 0.9 }
const GEN = { faithfulness: 0.9, answer_relevancy: 0.9 }

describe('metric sets', () => {
  it('never treats null as 0 and leaves lower-is-better out', () => {
    expect(usableMetrics(run('a', { hit_at_k: null, mrr: 0, avg_calls: 2 }))).toEqual(['mrr'])
  })
  it('shared pool is the intersection', () => {
    expect(sharedPool([run('a', { hit_at_k: 1, mrr: 1 }), run('b', { mrr: 1, recall_at_k: 1 })])).toEqual(['mrr'])
  })
})

describe('chart by metric count', () => {
  it('0-1 table, 2 line, 3+ radar', () => {
    expect([0, 1, 2, 3, 5].map(chartFor)).toEqual(['table', 'table', 'line', 'radar', 'radar'])
  })
  it('labels', () => {
    expect(overallLabel(4)).toBe('Overall over 4 metrics')
    expect(winnerLabel(1)).toBe('Winner on 1 metric')
  })
  it('chosen axes mix phases', () => {
    const o = evaluateCompare([run('a', { ...RET, ...GEN }), run('b', { ...RET, ...GEN })], ['hit_at_k', 'faithfulness', 'mrr'])
    expect(o.chart).toBe('radar')
    expect(o.axes).toEqual(['hit_at_k', 'mrr', 'faithfulness'])
  })
})

describe('overall and winner', () => {
  it('overall is the equal-weight mean, null if a value is missing', () => {
    expect(overallOver({ metrics: { hit_at_k: 0.5, mrr: 1 } }, ['hit_at_k', 'mrr'])).toBe(0.75)
    expect(overallOver({ metrics: { hit_at_k: 0.5 } }, ['hit_at_k', 'mrr'])).toBeNull()
  })
  it('tie-break: fewer bad metrics, then higher minimum, then lower cost', () => {
    const a = run('a', { hit_at_k: 0.5, mrr: 0.9 })   // bad hit_at_k (<0.6), mean 0.7
    const b = run('b', { hit_at_k: 0.7, mrr: 0.7 })   // mean 0.7, no bad
    expect(rankRuns([a, b], ['hit_at_k', 'mrr'])[0].run.label).toBe('b')
    const c = run('c', { hit_at_k: 0.65, mrr: 0.75 }) // mean 0.7, min 0.65
    const d = run('d', { hit_at_k: 0.7, mrr: 0.7 })   // mean 0.7, min 0.7
    expect(rankRuns([c, d], ['hit_at_k', 'mrr'])[0].run.label).toBe('d')
    const e = run('e', { hit_at_k: 0.7, mrr: 0.7 }, { cost_per_question: 0.05 })
    const f = run('f', { hit_at_k: 0.7, mrr: 0.7 }, { cost_per_question: 0.01 })
    expect(rankRuns([e, f], ['hit_at_k', 'mrr'])[0].run.label).toBe('f')
  })
  it('no run passes: no winner, best overall kept', () => {
    const o = evaluateCompare([run('a', { hit_at_k: 0.5, mrr: 0.5 }), run('b', { hit_at_k: 0.4, mrr: 0.5 })])
    expect(o.winner).toBeNull()
    expect(o.nonePasses).toBe(true)
    expect(o.best?.label).toBe('a')
  })
  it('winner can change when the shared set changes', () => {
    const a = run('a', { hit_at_k: 0.95, mrr: 0.95, faithfulness: 0.65 })
    const b = run('b', { hit_at_k: 0.8, mrr: 0.8, faithfulness: 0.9 })
    const c = run('c', { hit_at_k: 0.8, mrr: 0.8 })
    expect(evaluateCompare([a, b]).winner?.label).toBe('a')   // 0.85 vs 0.833
    expect(evaluateCompare([a, b], ['faithfulness']).winner?.label).toBe('b')
    expect(evaluateCompare([a, b, c]).axes).toEqual(['hit_at_k', 'mrr']) // c lacks faithfulness
  })
})

describe('missing metrics', () => {
  it('a null in one run drops that metric for everyone with a note', () => {
    const o = evaluateCompare([run('a', { ...RET }), run('b', { ...RET, mrr: null })])
    expect(o.shared).toEqual(['hit_at_k', 'recall_at_k'])
    expect(o.dropped).toEqual([{ metric: 'mrr', missingIn: ['b'] }])
    expect(o.notes[0]).toMatch(/MRR left out for every run/)
  })
  it('no shared metric: no chart, no winner, own metrics listed', () => {
    const o = evaluateCompare([run('a', { hit_at_k: 1 }), run('b', { faithfulness: 1 })])
    expect(o.chart).toBe('table')
    expect(o.winner).toBeNull()
    expect(o.nonePasses).toBe(false)
    expect(Object.values(o.own)).toEqual([['hit_at_k'], ['faithfulness']])
  })
})

describe('backup ladder', () => {
  it('merges short phases into one Mixed radar over all of S', () => {
    const shared = ['hit_at_k', 'faithfulness', 'answer_relevancy', 'selection_accuracy']
    const p = planPhases(shared)
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ id: 'mixed', ladder: 'mixed', chart: 'radar', axes: shared })
  })
  it('gives each phase the chart for its own count when one phase is long', () => {
    const p = planPhases(['hit_at_k', 'recall_at_k', 'mrr', 'faithfulness', 'answer_relevancy', 'selection_accuracy'])
    expect(p.map((x) => [x.id, x.chart])).toEqual([['retrieval', 'radar'], ['generation', 'line'], ['tools', 'table']])
  })
  it('S of 2 metrics is one line box, S of 1 one table box, nothing shared no box', () => {
    expect(planPhases(['hit_at_k', 'faithfulness'])).toMatchObject([{ id: 'shared', chart: 'line', ladder: 'small', axes: ['hit_at_k', 'faithfulness'] }])
    expect(planPhases(['mrr'])).toMatchObject([{ chart: 'table' }])
    expect(planPhases([])).toEqual([])
    const o = evaluateCompare([run('a', { hit_at_k: 1, mrr: 1 }), run('b', { hit_at_k: 1, mrr: 1 })])
    expect([o.chart, o.ladder]).toEqual(['line', 'small'])
  })
  it('suggests dropping the run that shrinks S the most', () => {
    const runs = [run('a', { ...RET }), run('b', { ...RET }), run('old', { hit_at_k: 0.9 })]
    const s = suggestDrop(runs)!
    expect(s).toMatchObject({ runName: 'old', gain: 2 })
    expect(s.text).toBe('Compare without old (+2 metrics)')
    const o = evaluateCompare(runs)
    expect(o.suggestion?.runName).toBe('old')
    expect(o.notComparable[runs[2].run_id]).toBe('not comparable: missing recall@k, MRR')
  })
  it('no suggestion with two runs or when no removal helps', () => {
    expect(suggestDrop([run('a', { mrr: 1 }), run('b', { hit_at_k: 1 })])).toBeNull()
    expect(suggestDrop([run('a', { mrr: 1 }), run('b', { hit_at_k: 1 }), run('c', { faithfulness: 1 })])).toBeNull()
  })
})

describe('warnings and limits', () => {
  it('warns, never blocks, on test sets, judges and few questions', () => {
    const o = evaluateCompare([run('a', RET), run('b', RET, { testset: 'set-2', judge_model: 'judge-b', questions: 4 })])
    expect(o.warnings.map((w) => w.kind)).toEqual(['testset_differs', 'judge_differs', 'too_few_questions'])
    expect(o.winner).not.toBeNull()
  })
  it('keeps lower-is-better metrics out of overall', () => {
    const o = evaluateCompare([run('a', { ...RET, avg_calls: 3 }), run('b', { ...RET, avg_calls: 1 })])
    expect(o.axes).not.toContain('avg_calls')
    expect(o.separate[o.ranked[0].run.run_id]).toHaveLength(1)
  })
  it('refuses 1 run and more than 20', () => {
    expect(evaluateCompare([run('a', RET)]).refusal).toBeTruthy()
    expect(evaluateCompare(Array.from({ length: 21 }, (_, i) => run(`r${i}`, RET))).refusal).toMatch(/At most 20/)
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

describe('optional Generation metrics', () => {
  const NEW = { semantic_similarity: 0.8, factual_correctness: 0.7 }
  it('two runs that both have them get a Generation radar (4 metrics)', () => {
    const plans = planPhases(sharedPool([run('a', { ...RET, ...GEN, ...NEW }), run('b', { ...RET, ...GEN, ...NEW })]))
    expect(plans.find((p) => p.id === 'generation')).toMatchObject({ chart: 'radar', axes: ['faithfulness', 'answer_relevancy', 'semantic_similarity', 'factual_correctness'] })
  })
  it('an old run without them keeps Generation at two metrics (line chart), nothing breaks', () => {
    const o = evaluateCompare([run('old', { ...RET, ...GEN }), run('new', { ...RET, ...GEN, ...NEW })])
    expect(o.phases.find((p) => p.id === 'generation')).toMatchObject({ chart: 'line', axes: ['faithfulness', 'answer_relevancy'] })
    expect(o.dropped.map((d) => d.metric)).toEqual(['semantic_similarity', 'factual_correctness'])
  })
  it('one optional metric alone gives three Generation metrics: a radar', () => {
    const plans = planPhases(sharedPool([run('a', { ...GEN, semantic_similarity: 0.8 }), run('b', { ...GEN, semantic_similarity: 0.6 })]))
    expect(plans).toEqual([expect.objectContaining({ id: 'generation', chart: 'radar' })])
  })
})
