import { describe, expect, it } from 'vitest'
import type { FolderRemovalPreview, Job } from '../../../../api/ingest-api'
import { progressLine, removalLines, removedLine, removeReducer, settle, UNKNOWN_JOB } from './remove-source-logic'
import type { RemovePhase } from './remove-source-logic'

const preview = (over: Partial<FolderRemovalPreview> = {}): FolderRemovalPreview => ({ name: 'paypal', documents: 3, chunks: 40, keyword_rows: 40, flags: 1, errors: 0, raw_files: 3, failed_folders: 0, runs: 1, testset_questions: 0, indexing: [], blocked: false, ...over })
const job = (over: Partial<Job> = {}): Job => ({ id: 'j', kind: 'remove_folder', status: 'running', done: 0, total: 3, message: '', result: null, error: null, started_at: 0, updated_at: 0, ...over })

describe('removeReducer', () => {
  it('goes loading -> confirm -> starting -> running', () => {
    let p: RemovePhase = { kind: 'loading' }
    p = removeReducer(p, { type: 'preview', preview: preview() })
    expect(p.kind).toBe('confirm')
    p = removeReducer(p, { type: 'start' })
    expect(p.kind).toBe('starting')
    p = removeReducer(p, { type: 'started', jobId: 'j1' })
    expect(p).toMatchObject({ kind: 'running', jobId: 'j1' })
  })
  it('a blocked preview is its own phase; a failed preview or start is a failure that can be retried', () => {
    expect(removeReducer({ kind: 'loading' }, { type: 'preview', preview: preview({ blocked: true, indexing: ['paypal/a.json'] }) }).kind).toBe('blocked')
    expect(removeReducer({ kind: 'loading' }, { type: 'previewFailed', message: 'nothing' })).toEqual({ kind: 'failed', message: 'nothing', ran: false })
    expect(removeReducer({ kind: 'starting', preview: preview() }, { type: 'startFailed', message: 'changed' })).toMatchObject({ kind: 'failed', message: 'changed' })
    expect(removeReducer({ kind: 'failed', message: 'x', ran: true }, { type: 'retry' })).toEqual({ kind: 'loading' })
  })
  it('ignores actions that do not fit the phase (a late preview cannot overwrite a running removal)', () => {
    const running: RemovePhase = { kind: 'running', preview: preview(), jobId: 'j' }
    expect(removeReducer(running, { type: 'preview', preview: preview() })).toBe(running)
    expect(removeReducer({ kind: 'loading' }, { type: 'start' })).toEqual({ kind: 'loading' })
  })
})

describe('settle', () => {
  const running: RemovePhase = { kind: 'running', preview: preview(), jobId: 'j' }
  it('keeps running while the job runs or has not answered', () => {
    expect(settle(running, { kind: 'loading' })).toBe(running)
    expect(settle(running, { kind: 'job', job: job({ done: 1 }) })).toBe(running)
  })
  it('finishes with done, failed (readable error) or an unknown job', () => {
    expect(settle(running, { kind: 'job', job: job({ status: 'done', done: 3 }) }).kind).toBe('done')
    expect(settle(running, { kind: 'job', job: job({ status: 'failed', error: 'disk full' }) })).toEqual({ kind: 'failed', message: 'disk full', ran: true })
    expect(settle(running, { kind: 'unknown' })).toEqual({ kind: 'failed', message: UNKNOWN_JOB, ran: true })
  })
  it('leaves other phases alone', () => {
    const c: RemovePhase = { kind: 'confirm', preview: preview() }
    expect(settle(c, { kind: 'unknown' })).toBe(c)
  })
})

describe('removalLines', () => {
  it('names every store and uses singular for one', () => {
    const lines = removalLines(preview({ documents: 1, chunks: 1234, failed_folders: 2 })).map((l) => l.text)
    expect(lines).toEqual(['1 document', '1,234 chunks', '40 keyword index rows', '1 flag', '0 error records', '3 raw original files', '2 quarantine folders', '1 run record'])
  })
})

describe('removedLine and progressLine', () => {
  it('say the same thing in the dialog and on the page', () => {
    expect(removedLine('paypal', preview({ documents: 1, chunks: 2 }), job({ message: 'Removed' }))).toBe('Removed 1 document and 2 chunks of paypal. Removed')
    expect(removedLine('paypal', preview({ documents: 3, chunks: 40 }), job())).toBe('Removed 3 documents and 40 chunks of paypal.')
    expect(progressLine(undefined)).toBeUndefined()
    expect(progressLine(job({ done: 1200, total: 3000, message: 'Deleting' }), 'documents')).toBe('1,200 of 3,000 documents. Deleting')
    expect(progressLine(job({ done: 1, total: 3 }))).toBe('1 of 3')
  })
})
