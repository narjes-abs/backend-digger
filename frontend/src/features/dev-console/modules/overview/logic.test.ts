import { describe, expect, it } from 'vitest'
import { lastRunVerdict, overviewKpis, problemCounts } from './logic'

describe('problemCounts', () => {
  it('sums errors and warnings over the areas', () => {
    expect(problemCounts([{ errors: 3, warnings: 1 }, { errors: 2, warnings: 5 }])).toEqual({ errors: 5, warnings: 6 })
    expect(problemCounts([])).toEqual({ errors: 0, warnings: 0 })
  })
})

describe('overviewKpis', () => {
  it('keeps only the glance tiles, in order', () => {
    const ids = ['sources', 'thumbs_up', 'cost_week', 'documents', 'retried', 'first_try_pass', 'partial', 'chunks', 'median_answer_ms', 'answers_with_source']
    expect(overviewKpis(ids.map((id) => ({ id }))).map((k) => k.id)).toEqual(['documents', 'chunks', 'answers_with_source', 'median_answer_ms', 'cost_week', 'first_try_pass'])
  })
})

describe('lastRunVerdict', () => {
  const st = (...s: Array<'done' | 'running' | 'waiting' | 'failed'>) => s.map((status) => ({ status }))
  it('is ok and folded when every stage is done', () => {
    expect(lastRunVerdict(st('done', 'done'), 4, 0)).toEqual({ tone: 'ok', text: 'All 2 stages done · 4 of 4 files indexed, 0 failed', needsLook: false })
  })
  it('is bad and open when a stage or a file failed', () => {
    expect(lastRunVerdict(st('done', 'failed'), 4, 1)).toMatchObject({ tone: 'bad', needsLook: true })
    expect(lastRunVerdict(st('done', 'done'), 4, 1)).toMatchObject({ tone: 'bad', needsLook: true })
  })
  it('is warn and open while a stage runs or waits', () => {
    expect(lastRunVerdict(st('done', 'running', 'waiting'), 4, 0)).toMatchObject({ tone: 'warn', needsLook: true })
  })
})
