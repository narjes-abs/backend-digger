import { describe, expect, it } from 'vitest'
import { MOCK_INGEST_LOG } from '../../../../api/mock-logs'
import { batchLog, errorLineLog, fileLog, sourceLog } from './logrefs'

describe('log references', () => {
  it('points at the first line naming the file, and falls back to the whole log', () => {
    const line = MOCK_INGEST_LOG.split('\n').findIndex((l) => l.includes('file=')) + 1
    const name = /file=(\S+) /.exec(MOCK_INGEST_LOG)?.[1] ?? ''
    expect(fileLog(name)).toEqual({ area: 'ingest', line: expect.any(Number) })
    expect(fileLog(name).line).toBeGreaterThanOrEqual(line)
    expect(fileLog('no-such-file.xyz').line).toBeUndefined()
    expect(sourceLog('no-such-source').line).toBeUndefined()
  })
  it('prefers the logged error line of a failed file', () => {
    expect(errorLineLog({ name: 'x', log_line: 7 }).line).toBe(7)
    expect(errorLineLog({ name: 'no-such-file.xyz', log_line: null }).line).toBeUndefined()
  })
  it('opens a batch at its start time', () => {
    expect(batchLog({ run_id: 'r1', started_at: 't' })).toEqual({ area: 'ingest', run_id: 'r1', from: 't' })
  })
})
