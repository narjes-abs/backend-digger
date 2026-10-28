import { describe, expect, it } from 'vitest'
import type { LogEntry } from '../../../../api/dev-types'
import { filterEntries, isLevelFilter, isSinceFilter, problemShare } from './filter'

const NOW = '2026-10-20T09:00:00Z'
const mk = (line: number, time: string, level: LogEntry['level'], message: string): LogEntry => ({ line, time, level, area: 'api', message })
const entries = [
  mk(1, '2026-10-20T08:30:00Z', 'INFO', 'request ok path=/chat'),
  mk(2, '2026-10-20T05:00:00Z', 'ERROR', 'server error code=boom'),
  mk(3, '2026-10-19T01:00:00Z', 'WARN', 'Rejected request'),
]

describe('filterEntries', () => {
  it('returns newest first when nothing is filtered', () => {
    expect(filterEntries(entries, { level: 'all', text: '', since: 'all' }, NOW).map((e) => e.line)).toEqual([3, 2, 1])
  })
  it('filters by level', () => {
    expect(filterEntries(entries, { level: 'ERROR', text: '', since: 'all' }, NOW).map((e) => e.line)).toEqual([2])
  })
  it('matches text case-insensitively and ignores surrounding spaces', () => {
    expect(filterEntries(entries, { level: 'all', text: '  REJECTED ', since: 'all' }, NOW).map((e) => e.line)).toEqual([3])
  })
  it('filters by time window relative to now', () => {
    expect(filterEntries(entries, { level: 'all', text: '', since: '1h' }, NOW).map((e) => e.line)).toEqual([1])
    expect(filterEntries(entries, { level: 'all', text: '', since: '6h' }, NOW).map((e) => e.line)).toEqual([2, 1])
    expect(filterEntries(entries, { level: 'all', text: '', since: '24h' }, NOW).map((e) => e.line)).toEqual([2, 1])
  })
  it('combines filters', () => {
    expect(filterEntries(entries, { level: 'INFO', text: 'error', since: 'all' }, NOW)).toEqual([])
  })
})

describe('problemShare', () => {
  it('is 0 without entries', () => expect(problemShare([])).toBe(0))
  it('counts warnings and errors', () => expect(problemShare([{ info: 6, warn: 1, error: 1 }, { info: 2, warn: 0, error: 0 }])).toBe(20))
})

describe('type guards', () => {
  it('accept known values only', () => {
    expect(isLevelFilter('WARN')).toBe(true)
    expect(isLevelFilter('x')).toBe(false)
    expect(isSinceFilter('6h')).toBe(true)
    expect(isSinceFilter(null)).toBe(false)
  })
})
