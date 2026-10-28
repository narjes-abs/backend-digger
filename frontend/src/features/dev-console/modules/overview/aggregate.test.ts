import { describe, expect, it } from 'vitest'
import { busiestPoint, costPerQuestion, formatMoney, formatMs, formatPct, localUsagePoints, sortGaps } from './aggregate'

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

describe('localUsagePoints', () => {
  const pt = (t: string) => ({ t, label: 'utc', questions: 1, tokens_in: 0, tokens_out: 0, cost: 0 })
  it('labels hour buckets and day buckets from t in local time', () => {
    const tz = process.env.TZ
    try {
      process.env.TZ = 'Europe/Berlin'
      expect(localUsagePoints([pt('2026-10-28T16:00:00Z'), pt('2026-10-28T17:00:00Z')]).map((p) => p.label)).toEqual(['17:00', '18:00'])
      expect(localUsagePoints([pt('2026-10-22T00:00:00Z'), pt('2026-10-23T00:00:00Z')]).map((p) => p.label)).toEqual(['10-22', '10-23'])
    } finally {
      process.env.TZ = tz
    }
  })
})
