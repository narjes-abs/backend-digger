import { describe, expect, it } from 'vitest'
import { applyIngestEvent, newRunRecord } from '../../../../api/dev-logic'
import type { IngestEvent, IngestRunRecord, IngestStage, IngestStatus } from '../../../../api/dev-types'
import { INGEST_STAGES } from '../../../../api/dev-types'
import { failedByStage, orbCounts, orbOutputs, orbPhase, orbRing, orbSources } from './ingest-orb-logic'

let seq = 0
function progress(file: string, stage: IngestStage, status: IngestStatus, total = 0): IngestEvent {
  return { v: 1, session_id: 's', seq: seq++, type: 'ingest_progress', data: { file, stage, status, done: status === 'done' ? total : 0, total, message: '' } }
}
const done = (files: number, chunks: number, failed: number): IngestEvent => ({ v: 1, session_id: 's', seq: seq++, type: 'ingest_done', data: { files, chunks, failed } })

function fold(run: IngestRunRecord, events: IngestEvent[]): IngestRunRecord {
  return events.reduce((r, e) => applyIngestEvent(r, e, '2026-01-01T00:00:00Z'), run)
}
/** Marks every stage of a file done, with `chunks` on the embedding stage. */
function finishFile(file: string, chunks: number): IngestEvent[] {
  return INGEST_STAGES.map((s) => progress(file, s, 'done', s === 'embedding' ? chunks : 0))
}

const base = (files: string[]) => newRunRecord('r1', '2026-01-01T00:00:00Z', files)

const inProgress = () => fold(base(['a.json', 'b.pdf', 'c.md']), [
  ...finishFile('a.json', 100),
  progress('b.pdf', 'received', 'done'),
  progress('b.pdf', 'loading', 'done'),
  progress('b.pdf', 'chunking', 'running', 10),
])

const twoFailures = () => fold(base(['a.json', 'b.pdf', 'c.tex', 'd.txt']), [
  ...finishFile('a.json', 100),
  progress('b.pdf', 'received', 'done'),
  progress('b.pdf', 'loading', 'failed'),
  progress('c.tex', 'received', 'done'),
  progress('c.tex', 'loading', 'done'),
  progress('c.tex', 'chunking', 'done', 8),
  progress('c.tex', 'embedding', 'failed', 8),
  ...finishFile('d.txt', 40),
  done(4, 140, 2),
])

const allDone = () => fold(base(['a.json', 'b.md']), [...finishFile('a.json', 100), ...finishFile('b.md', 240)])

describe('orbPhase', () => {
  it('is idle without a run or files', () => {
    expect(orbPhase(null, false)).toBe('idle')
    expect(orbPhase(base([]), true)).toBe('idle')
  })
  it('is working while files are in progress', () => {
    expect(orbPhase(inProgress(), true)).toBe('working')
    expect(orbPhase(inProgress(), false)).toBe('working')
  })
  it('is finished with a summary, finished_at, or when nothing is running', () => {
    expect(orbPhase(twoFailures(), true)).toBe('finished')
    expect(orbPhase({ ...inProgress(), finished_at: 'x' }, true)).toBe('finished')
    expect(orbPhase(allDone(), false)).toBe('finished')
    expect(orbPhase(allDone(), true)).toBe('working')
  })
})

describe('orbRing', () => {
  it('marks active, done and waiting stages of a run in progress', () => {
    const ring = orbRing(inProgress())
    expect(ring.chunking).toBe('active')
    expect(ring.received).toBe('waiting')
    expect(ring.embedding).toBe('waiting')
  })
  it('marks failed stages and ignores failed files for done', () => {
    const ring = orbRing(twoFailures())
    expect(ring.loading).toBe('failed')
    expect(ring.embedding).toBe('failed')
    expect(ring.received).toBe('done')
    expect(ring.chunking).toBe('done')
    expect(ring.saving).toBe('done')
  })
  it('lets active win over failed', () => {
    const run = fold(base(['a.json', 'b.json']), [progress('a.json', 'loading', 'failed'), progress('b.json', 'loading', 'running')])
    expect(orbRing(run).loading).toBe('active')
  })
  it('is all done for a finished run and all waiting for an empty one', () => {
    expect(Object.values(orbRing(allDone()))).toEqual(Array(6).fill('done'))
    expect(Object.values(orbRing(base([])))).toEqual(Array(6).fill('waiting'))
  })
})

describe('orbSources', () => {
  it('groups by kind in a stable order', () => {
    const run = base(['z.json', 'a.json', 'x.tex', 'n.txt', 'o.md', 'p.pdf', 'q.docx', 'r.csv', 'noext'])
    expect(orbSources(run)).toEqual([
      { kind: 'json', label: 'JSON', count: 2 },
      { kind: 'latex', label: 'LaTeX', count: 1 },
      { kind: 'pdf', label: 'PDF', count: 1 },
      { kind: 'text', label: 'Text', count: 2 },
      { kind: 'csv', label: 'CSV', count: 1 },
      { kind: 'docx', label: 'DOCX', count: 1 },
      { kind: 'unknown', label: 'Other', count: 1 },
    ])
  })
  it('treats URLs as api, even with a .json ending', () => {
    const run = base(['https://example.com/openapi.json', 'http://example.com/api', 'a.json'])
    expect(orbSources(run)).toEqual([
      { kind: 'json', label: 'JSON', count: 1 },
      { kind: 'api', label: 'API URLs', count: 2 },
    ])
  })
  it('is empty for an empty run', () => {
    expect(orbSources(base([]))).toEqual([])
  })
})

describe('orbCounts', () => {
  it('counts outcomes and chunks of finished files only', () => {
    expect(orbCounts(inProgress())).toEqual({ files: 3, saved: 1, failed: 0, running: 1, queued: 1, chunks: 100 })
    expect(orbCounts(twoFailures())).toEqual({ files: 4, saved: 2, failed: 2, running: 0, queued: 0, chunks: 140 })
  })
  it('is zero for an empty run', () => {
    expect(orbCounts(base([]))).toEqual({ files: 0, saved: 0, failed: 0, running: 0, queued: 0, chunks: 0 })
  })
})

describe('failedByStage', () => {
  it('lists one entry per failing stage in stage order', () => {
    expect(failedByStage(twoFailures())).toEqual([
      { stage: 'loading', label: 'Loading', count: 1, firstFile: 'b.pdf' },
      { stage: 'embedding', label: 'Embedding', count: 1, firstFile: 'c.tex' },
    ])
  })
  it('counts several files at one stage and uses error.stage as a fallback', () => {
    let run = fold(base(['a.json', 'b.json', 'c.json']), [progress('a.json', 'writing_vectors', 'failed'), progress('b.json', 'writing_vectors', 'failed')])
    run = { ...run, files: run.files.map((f) => (f.file === 'c.json' ? { ...f, error: { code: 'x', message: 'm', stage: 'saving' as const }, stages: { ...f.stages, saving: { ...f.stages.saving, status: 'failed' as const } } } : f)) }
    expect(failedByStage(run)).toEqual([
      { stage: 'writing_vectors', label: 'Vectors', count: 2, firstFile: 'a.json' },
      { stage: 'saving', label: 'Saving', count: 1, firstFile: 'c.json' },
    ])
  })
  it('is empty when nothing failed', () => {
    expect(failedByStage(allDone())).toEqual([])
  })
})

describe('orbOutputs', () => {
  it('shows saved, chunks, failures by stage, then the log', () => {
    expect(orbOutputs(twoFailures())).toEqual([
      { id: 'saved', label: 'Saved', value: '2 files', tone: 'ok', target: { kind: 'section', id: 'ingest-documents' } },
      { id: 'chunks', label: 'Chunks written', value: '140', tone: 'ok', target: { kind: 'section', id: 'ingest-documents' } },
      { id: 'failed-loading', label: 'Failed · Loading', value: '1', tone: 'bad', target: { kind: 'log', file: 'b.pdf' } },
      { id: 'failed-embedding', label: 'Failed · Embedding', value: '1', tone: 'bad', target: { kind: 'log', file: 'c.tex' } },
      { id: 'log', label: 'Run log', value: 'Open', tone: 'neutral', target: { kind: 'log' } },
    ])
  })
  it('uses the singular for one file', () => {
    const run = fold(base(['a.json']), finishFile('a.json', 5))
    expect(orbOutputs(run).map((o) => o.value)).toEqual(['1 file', '5', 'Open'])
  })
  it('omits saved and chunks when there are none', () => {
    expect(orbOutputs(base([])).map((o) => o.id)).toEqual(['log'])
    expect(orbOutputs(inProgress()).map((o) => o.id)).toEqual(['saved', 'chunks', 'log'])
  })
})
