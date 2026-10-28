import { describe, expect, it } from 'vitest'
import type { IngestEvent } from '../../../../../api/dev-types'
import { changesChunks, liveStatus, newIds, refetchDue } from './map-live'

const progress = (stage: 'chunking' | 'writing_vectors' | 'saving', status: 'waiting' | 'running' | 'done'): IngestEvent =>
  ({ v: 1, session_id: 's', seq: 0, type: 'ingest_progress', data: { file: 'a.json', stage, status, done: 1, total: 2, message: '' } })

describe('newIds', () => {
  it('returns the ids that were not in the previous map', () => {
    expect(newIds([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }])).toEqual(['c', 'd'])
  })
  it('is empty on the first load and when nothing was added', () => {
    expect(newIds(null, [{ id: 'a' }])).toEqual([])
    expect(newIds([{ id: 'a' }], [{ id: 'a' }])).toEqual([])
    expect(newIds([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }])).toEqual([])
  })
})

describe('changesChunks', () => {
  it('is true for writing_vectors, saving and done', () => {
    expect(changesChunks(progress('writing_vectors', 'running'))).toBe(true)
    expect(changesChunks(progress('saving', 'done'))).toBe(true)
    expect(changesChunks({ v: 1, session_id: 's', seq: 1, type: 'ingest_done', data: { files: 1, chunks: 2, failed: 0 } })).toBe(true)
  })
  it('is false for earlier stages, waiting stages and errors', () => {
    expect(changesChunks(progress('chunking', 'running'))).toBe(false)
    expect(changesChunks(progress('saving', 'waiting'))).toBe(false)
    expect(changesChunks({ v: 1, session_id: 's', seq: 1, type: 'ingest_error', data: { file: 'a', code: 'x', message: 'm' } })).toBe(false)
  })
})

describe('refetchDue', () => {
  it('allows one request per 2 seconds', () => {
    expect(refetchDue(null, 100)).toBe(true)
    expect(refetchDue(1000, 2500)).toBe(false)
    expect(refetchDue(1000, 3000)).toBe(true)
  })
})

describe('liveStatus', () => {
  it('words the running and idle states', () => {
    expect(liveStatus(true, 3, 90)).toBe('Ingesting: 3 new chunks so far')
    expect(liveStatus(true, 1, 90)).toBe('Ingesting: 1 new chunk so far')
    expect(liveStatus(false, 0, 90)).toBe('Up to date: 90 chunks')
  })
})
