import { describe, expect, it } from 'vitest'
import { busiestPoint, costPerQuestion, formatAge, formatMoney, formatMs, formatPct, isRange, sortByAge, sortGaps } from './aggregate'

describe('aggregate', () => {
  it('costPerQuestion handles zero', () => {
    expect(costPerQuestion({ questions: 0, cost: 3 })).toBe(0)
    expect(costPerQuestion({ questions: 4, cost: 2 })).toBe(0.5)
  })
  it('formatMoney', () => expect(formatMoney(4.834)).toBe('$4.83'))
  it('busiestPoint picks the max and handles empty', () => {
    const p = (label: string, questions: number) => ({ t: label, label, questions, tokens_in: 0, tokens_out: 0, cost: 0 })
    expect(busiestPoint([p('a', 2), p('b', 9), p('c', 4)])?.label).toBe('b')
    expect(busiestPoint([])).toBeUndefined()
  })
  it('sortGaps puts missing first, most asked first', () => {
    const rows = [
      { api: 'a', title: 'a', exists: true, asked: 9 },
      { api: 'b', title: 'b', exists: false, asked: 1 },
      { api: 'c', title: 'c', exists: false, asked: 5 },
    ]
    expect(sortGaps(rows).map((r) => r.api)).toEqual(['c', 'b', 'a'])
    expect(rows[0].api).toBe('a')
  })
  it('sortByAge oldest first', () => expect(sortByAge([{ age_days: 1 }, { age_days: 9 }]).map((r) => r.age_days)).toEqual([9, 1]))
  it('formatAge', () => {
    expect(formatAge(0.8)).toBe('today')
    expect(formatAge(1.4)).toBe('1 day')
    expect(formatAge(9.1)).toBe('9 days')
  })
  it('isRange', () => {
    expect(isRange('7d')).toBe(true)
    expect(isRange('1y')).toBe(false)
  })
})

describe('formatMs and formatPct', () => {
  it('formats milliseconds, seconds and unknowns', () => {
    expect(formatMs(850)).toBe('850 ms')
    expect(formatMs(3400)).toBe('3.4 s')
    expect(formatMs(null)).toBe('-')
    expect(formatPct(79.66)).toBe('79.7%')
    expect(formatPct(undefined)).toBe('-')
  })
})
