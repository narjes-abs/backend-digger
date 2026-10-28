import { describe, expect, it } from 'vitest'
import { formatCost, formatCount, formatMs, formatPercent, formatRatio, formatScore, formatShare } from './format'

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
  it('formatShare drops a useless decimal', () => {
    expect(formatShare(20)).toBe('20%')
    expect(formatShare(12.5)).toBe('12.5%')
    expect(formatShare(0)).toBe('0%')
    expect(formatShare(79.66)).toBe('79.7%')
  })
  it('formatScore', () => {
    expect(formatScore(0.834)).toBe('0.83')
    expect(formatScore(0)).toBe('0.00')
    expect(formatScore(1)).toBe('1.00')
    expect(formatScore(-0.04)).toBe('-0.04')
    expect(formatScore(null)).toBe('–')
    expect(formatScore(undefined, '-')).toBe('-')
    expect(formatScore(Number.NaN)).toBe('–')
  })
  it('formatCount', () => {
    expect(formatCount(0)).toBe('0')
    expect(formatCount(999)).toBe('999')
    expect(formatCount(56687)).toBe('56,687')
    expect(formatCount(-1234)).toBe('-1,234')
  })
})
