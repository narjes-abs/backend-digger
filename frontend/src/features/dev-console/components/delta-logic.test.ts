import { describe, expect, it } from 'vitest'
import { deltaLabel, deltaOf } from './delta-logic'

describe('deltaOf', () => {
  it('higher is better: up is good, down is bad', () => {
    expect(deltaOf(82, { prev: 76.5, better: 'higher', unit: 'pp' })).toEqual({ amount: 5.5, text: '+5.5 pp', arrow: '▲', tone: 'good' })
    expect(deltaOf(70, { prev: 76.5, better: 'higher', unit: 'pp' })).toMatchObject({ text: '-6.5 pp', arrow: '▼', tone: 'bad' })
  })
  it('lower is better: down is good, up is bad', () => {
    expect(deltaOf(12, { prev: 16, better: 'lower', unit: 'pp' })).toMatchObject({ text: '-4.0 pp', arrow: '▼', tone: 'good' })
    expect(deltaOf(6, { prev: 4.5, better: 'lower', unit: 'pp' })).toMatchObject({ text: '+1.5 pp', arrow: '▲', tone: 'bad' })
  })
  it('formats ms and counts without decimals', () => {
    expect(deltaOf(2400, { prev: 2900, better: 'lower', unit: 'ms' }).text).toBe('-500 ms')
    expect(deltaOf(1500, { prev: 100, better: 'lower', unit: 'ms' }).text).toBe('+1,400 ms')
    expect(deltaOf(9, { prev: 5, better: 'higher', unit: 'count' }).text).toBe('+4')
  })
  it('a change that rounds to zero is a tie', () => {
    expect(deltaOf(75, { prev: 75, better: 'higher', unit: 'pp' })).toEqual({ amount: 0, text: 'no change', arrow: '▬', tone: 'tie' })
    expect(deltaOf(75.04, { prev: 75, better: 'lower', unit: 'pp' }).tone).toBe('tie')
  })
  it('has a sentence for screen readers', () => {
    expect(deltaLabel(deltaOf(82, { prev: 76.5, better: 'higher', unit: 'pp' }))).toBe('+5.5 pp against the previous period, better')
    expect(deltaLabel(deltaOf(5, { prev: 5, better: 'higher', unit: 'count' }))).toBe('No change against the previous period')
  })
})
