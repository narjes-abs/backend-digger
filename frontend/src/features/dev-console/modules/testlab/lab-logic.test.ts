import { describe, expect, it } from 'vitest'
import type { TestRow } from '../../../../api/dev-types'
import { formatMs, formatRatio } from '../../../../api/format'
import { disagreements, formatSummaryDelta, modeFromParams, summaryDelta } from './lab-logic'

const row = (id: string, hit: boolean): TestRow => ({ question_id: id, hit, score: 0.5, ms: 100, answer: '', retrieved: [] })

describe('lab-logic', () => {
  it('summaryDelta is b minus a', () => {
    const d = summaryDelta({ total: 10, hits: 7, hit_rate: 0.7, avg_score: 0.8, avg_ms: 2000 }, { total: 10, hits: 9, hit_rate: 0.9, avg_score: 0.85, avg_ms: 2500 })
    expect(d.hit_rate).toBeCloseTo(0.2)
    expect(d.avg_score).toBeCloseTo(0.05)
    expect(d.avg_ms).toBe(500)
  })
  it('formats', () => {
    expect(formatRatio(0.7)).toBe('70%')
    expect(formatMs(850)).toBe('850 ms')
    expect(formatMs(2134)).toBe('2.1 s')
    expect(formatSummaryDelta(0.2, 'pts')).toBe('+20 pts')
    expect(formatSummaryDelta(-0.04, 'score')).toBe('-0.04')
    expect(formatSummaryDelta(0, 'ms')).toBe('0 ms')
    expect(formatSummaryDelta(-312.4, 'ms')).toBe('-312 ms')
  })
  it('disagreements', () => {
    expect(disagreements([row('a', true), row('b', false), row('c', true)], [row('a', true), row('b', true)])).toEqual(['b'])
  })
})

describe('modeFromParams', () => {
  it('reads ?mode and keeps the old ?tab=search link working', () => {
    expect(modeFromParams(new URLSearchParams(''))).toBe('profile')
    expect(modeFromParams(new URLSearchParams('mode=custom'))).toBe('custom')
    expect(modeFromParams(new URLSearchParams('tab=search'))).toBe('custom')
    expect(modeFromParams(new URLSearchParams('tab=playground'))).toBe('profile')
    expect(modeFromParams(new URLSearchParams('mode=profile&tab=search'))).toBe('profile')
    expect(modeFromParams(new URLSearchParams('mode=nope'))).toBe('profile')
  })
})
