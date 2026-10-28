import { describe, expect, it } from 'vitest'
import { formatCost, formatMs, formatPercent, formatRatio } from './format'

describe('shared formatters', () => {
  it('formatMs', () => {
    expect(formatMs(850)).toBe('850 ms')
    expect(formatMs(1234)).toBe('1.2 s')
    expect(formatMs(null)).toBe('–')
    expect(formatMs(undefined, '-')).toBe('-')
  })
  it('formatCost', () => {
    expect(formatCost(0.0012)).toBe('$0.0012')
    expect(formatCost(0.252)).toBe('$0.25')
    expect(formatCost(0)).toBe('$0.00')
    expect(formatCost(null)).toBe('–')
  })
  it('formatRatio and formatPercent', () => {
    expect(formatRatio(0.834)).toBe('83%')
    expect(formatRatio(null)).toBe('–')
    expect(formatPercent(79.66)).toBe('79.7%')
    expect(formatPercent(null)).toBe('-')
  })
})
