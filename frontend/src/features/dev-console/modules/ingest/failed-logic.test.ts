import { describe, expect, it } from 'vitest'
import type { IngestFailed } from '../../../../api/dev-real'
import { countByCode, failedPaths, failedRows, failureTotals, groupByFile } from './failed-logic'

const data: IngestFailed = {
  errors: [
    { run_id: 'r1', file: 'a.json', code: 'parse_failed', message: 'bad', at: '2026-01-01T00:00:01Z', failed_dir: 'failed/r1/a.json', files: ['failed/r1/a.json/a.json', 'failed/r1/a.json/error.json'] },
    { run_id: 'r2', file: 'b.json', code: 'parse_failed', message: 'bad', at: '2026-01-03T00:00:01Z', failed_dir: null, files: [] },
  ],
  flags: [{ run_id: 'r1', file: 'c.md', chunk_index: 2, location: 'L3', rule: 'secret', excerpt: 'x', at: '2026-01-02T00:00:00Z', failed_dir: 'failed/r1/c.md', files: ['failed/r1/c.md/flagged.json'] }],
}

describe('failed-logic', () => {
  it('splits paths by role', () => {
    expect(failedPaths(['d/x.json', 'd/error.json', 'd/flagged.json'])).toEqual({ original: 'd/x.json', errorJson: 'd/error.json', flaggedJson: 'd/flagged.json' })
    expect(failedPaths([])).toEqual({})
  })
  it('merges errors and flags, newest first', () => {
    const rows = failedRows(data)
    expect(rows.map((r) => r.file)).toEqual(['b.json', 'c.md', 'a.json'])
    expect(rows[1].kind).toBe('flag')
    expect(rows[1].flaggedJson).toBe('failed/r1/c.md/flagged.json')
    expect(rows[2].errorJson).toBe('failed/r1/a.json/error.json')
    expect(rows[0].original).toBeUndefined()
  })
  it('carries the log line and step of an error, none for a flag', () => {
    const withLine: IngestFailed = { ...data, errors: [{ ...data.errors[0], log_line: 828, phase: 'Loading' }, data.errors[1]] }
    const byFile = Object.fromEntries(failedRows(withLine).map((r) => [r.file, r]))
    expect(byFile['a.json']).toMatchObject({ logLine: 828, phase: 'Loading' })
    expect(byFile['b.json'].logLine).toBeNull()
    expect(byFile['c.md'].logLine).toBeNull()
  })
  it('counts by code', () => {
    expect(countByCode(failedRows(data))).toEqual([{ code: 'parse_failed', count: 2 }, { code: 'secret', count: 1 }])
  })
  it('groups rows per file, latest first, counting runs', () => {
    const d: IngestFailed = {
      errors: [...data.errors, { run_id: 'r3', file: 'a.json', code: 'embedding_failed', message: 'later', at: '2026-01-05T00:00:00Z', stage: 'embedding', failed_dir: null, files: [] },
        { run_id: 'r3', file: 'a.json', code: 'x', message: 'same run', at: '2026-01-05T00:00:01Z', failed_dir: null, files: [] }],
      flags: data.flags,
    }
    const groups = groupByFile(failedRows(d))
    expect(groups.map((g) => g.file)).toEqual(['a.json', 'b.json', 'c.md'])
    expect(groups[0].runs).toBe(2)
    expect(groups[0].latest.message).toBe('same run')
    expect(groups[0].earlier.map((r) => r.run)).toEqual(['r3', 'r1'])
    expect(groups[1].earlier).toEqual([])
    expect(failureTotals(d)).toEqual({ files: 2, failures: 4 })
  })
})
