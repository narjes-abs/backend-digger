import { describe, expect, it } from 'vitest'
import type { LogStats } from '../../../../api/dev-real'
import { bestAreas, defaultArea, formatShare, rawWindowStart, sinceIso, tailStart } from './logic'

const st = (area: LogStats['area'], error: number, total: number): LogStats => ({
  area, range: '24h', unit: 'hour', since: '', until: '', lines: total, total, counts: { DEBUG: 0, INFO: total - error, WARN: 0, ERROR: error },
  error_share: total ? Math.round((error / total) * 1000) / 10 : 0, problem_share: 0, buckets: [], busiest: null, top_messages: [],
  first_time: null, last_time: null, first_error_line: null, verdict: '',
})

describe('bestAreas', () => {
  it('names the leader per metric', () => {
    const b = bestAreas([st('agent', 2, 10), st('api', 1, 100), st('ingest', 0, 5)])
    expect(b).toEqual({ mostErrors: 'agent', highestShare: 'agent', busiest: 'api' })
  })
  it('has no leader when all zero or tied', () => {
    expect(bestAreas([st('agent', 0, 5), st('api', 0, 5)])).toEqual({ mostErrors: undefined, highestShare: undefined, busiest: undefined })
    expect(bestAreas([st('agent', 2, 10), st('api', 2, 10)]).mostErrors).toBeUndefined()
  })
})

describe('defaultArea', () => {
  it('opens the area with most errors, else the first', () => {
    expect(defaultArea([st('ingest', 0, 5), st('agent', 3, 9)])).toBe('agent')
    expect(defaultArea([st('ingest', 0, 5), st('agent', 0, 9)])).toBe('ingest')
    expect(defaultArea([])).toBeUndefined()
  })
})

describe('sinceIso', () => {
  it('is relative to now', () => {
    expect(sinceIso('6h', new Date('2026-10-25T12:00:00Z'))).toBe('2026-10-25T06:00:00.000Z')
    expect(sinceIso('all', new Date())).toBeUndefined()
  })
})

describe('raw windows', () => {
  it('puts context above the target and stays inside the file', () => {
    expect(rawWindowStart(1000, 5000)).toBe(700)
    expect(rawWindowStart(10, 5000)).toBe(1)
    expect(rawWindowStart(4990, 5000)).toBe(3001)
    expect(rawWindowStart(50, 100)).toBe(1)
  })
  it('tail starts so the last lines fit', () => {
    expect(tailStart(5000)).toBe(3001)
    expect(tailStart(100)).toBe(1)
  })
})

describe('formatShare', () => {
  it('drops a useless decimal', () => {
    expect(formatShare(20)).toBe('20%')
    expect(formatShare(12.5)).toBe('12.5%')
  })
})
