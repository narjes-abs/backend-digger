import { describe, expect, it } from 'vitest'
import type { LogStats } from '../../../../api/dev-real'
import { allAreasOf, areaOf, defaultArea, queryOf, rangeOf, withArea, withParam, withRange } from './page-state'

const st = (area: LogStats['area'], error: number, total: number): LogStats => ({
  area, range: '24h', unit: 'hour', since: '', until: '', lines: total, total, counts: { DEBUG: 0, INFO: total - error, WARN: 0, ERROR: error },
  error_share: total ? Math.round((error / total) * 1000) / 10 : 0, problem_share: 0, buckets: [], busiest: null, top_messages: [],
  first_time: null, last_time: null, first_error_line: null, verdict: '',
})

describe('defaultArea', () => {
  it('opens the area with most errors, else the first', () => {
    expect(defaultArea([st('ingest', 0, 5), st('agent', 3, 9)])).toBe('agent')
    expect(defaultArea([st('ingest', 0, 5), st('agent', 0, 9)])).toBe('ingest')
    expect(defaultArea([])).toBeUndefined()
  })
})

describe('areaOf', () => {
  const all = [st('ingest', 0, 5), st('agent', 3, 9)]
  const areas: LogStats['area'][] = ['ingest', 'agent']
  it('takes the area from the address when the source offers it, else the default', () => {
    expect(areaOf(new URLSearchParams('area=ingest'), areas, all)).toBe('ingest')
    expect(areaOf(new URLSearchParams('area=nope'), areas, all)).toBe('agent')
    expect(areaOf(new URLSearchParams(), ['ingest'], all)).toBe('agent')
    expect(areaOf(new URLSearchParams('area=agent'), ['ingest'], [])).toBe('ingest')
  })
})

describe('address parameters', () => {
  it('sets or removes one parameter without touching the input', () => {
    const p = new URLSearchParams('q=a&all=1')
    expect(withParam(p, 'q', 'b').toString()).toBe('q=b&all=1')
    expect(withParam(p, 'q', '').toString()).toBe('all=1')
    expect(p.toString()).toBe('q=a&all=1')
  })
  it('reads the search, the all-areas switch and the range', () => {
    expect(queryOf(new URLSearchParams('q=level%3Aerror'))).toBe('level:error')
    expect(queryOf(new URLSearchParams())).toBe('')
    expect(allAreasOf(new URLSearchParams('all=1'))).toBe(true)
    expect(allAreasOf(new URLSearchParams('all=0'))).toBe(false)
    expect(rangeOf(new URLSearchParams('range=7d'))).toBe('7d')
    expect(rangeOf(new URLSearchParams('range=1y'))).toBe('24h')
  })
  it('leaves the default range out of the address', () => {
    expect(withRange(new URLSearchParams('range=30d&q=x'), '24h').toString()).toBe('q=x')
    expect(withRange(new URLSearchParams('q=x'), '7d').toString()).toBe('q=x&range=7d')
  })
  it('keeps the search and the range when another area is picked', () => {
    expect(withArea(new URLSearchParams('area=api&range=7d&q=a&all=1&other=1'), 'agent').toString()).toBe('area=agent&range=7d&q=a&all=1')
    expect(withArea(new URLSearchParams('area=api'), 'agent').toString()).toBe('area=agent')
  })
})
