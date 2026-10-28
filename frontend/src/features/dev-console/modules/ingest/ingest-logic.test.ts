import { describe, expect, it } from 'vitest'
import { clampPercent, docIdsOfSource, filterDocs, isUploadable, mockFolderName, mockSummary, parseSse, pickSupported, sourceAges, statusCounts, summarize, verdict } from './ingest-logic'
import type { LiveDocument, LiveSource, MockResult } from './ingest-logic'

const doc = (id: string, status: LiveDocument['status'], over: Partial<LiveDocument> = {}): LiveDocument => ({
  id, name: `${id}.md`, source: 'Uploaded files', source_id: 'uploaded-files', type: 'md', size: 1, chunks: 3, status,
  updated_at: '2026-10-25T10:00:00.000Z', error: null, last_run_id: 'r1', ...over,
})
const src: LiveSource = { id: 'uploaded-files', kind: 'file_upload', name: 'Uploaded files', documents: 3, chunks: 9, failed: 1, stale_docs: 1, stale: false, status: 'failed', last_indexed: null }
const docs = [doc('a', 'indexed'), doc('b', 'failed', { error: 'parse_failed' }), doc('c', 'stale')]

describe('summary and verdict', () => {
  it('counts documents, chunks, sources, stale, failing', () => {
    expect(summarize([src], docs)).toEqual({ documents: 3, chunks: 9, sources: 1, stale: 1, failing: 1, indexing: 0 })
  })
  it('names the worst problem first', () => {
    expect(verdict(summarize([src], docs))).toMatchObject({ tone: 'bad' })
    expect(verdict(summarize([src], docs)).text).toContain('1 document is failing')
    expect(verdict(summarize([src], [doc('a', 'indexed'), doc('c', 'stale'), doc('d', 'stale')]))).toMatchObject({ tone: 'warn', text: expect.stringContaining('2 documents are older than 7 days') })
    expect(verdict(summarize([src], [doc('a', 'indexed')]))).toEqual({ tone: 'ok', text: 'The only document is indexed and fresh.' })
    expect(verdict(summarize([src], [doc('a', 'indexed'), doc('b', 'indexed')])).text).toBe('All 2 documents are indexed and fresh.')
    expect(verdict(summarize([], []))).toMatchObject({ tone: 'warn' })
  })
})

describe('documents table', () => {
  it('filters by status and name', () => {
    expect(filterDocs(docs, 'failed').map((d) => d.id)).toEqual(['b'])
    expect(filterDocs(docs, 'all', 'C.MD').map((d) => d.id)).toEqual(['c'])
    expect(filterDocs(docs, 'all')).toHaveLength(3)
  })
  it('counts per status', () => {
    expect(statusCounts(docs)).toEqual({ all: 3, indexed: 1, indexing: 0, failed: 1, stale: 1 })
  })
  it('lists the ids of one source', () => {
    expect(docIdsOfSource([...docs, doc('z', 'indexed', { source_id: 'other' })], 'uploaded-files')).toEqual(['a', 'b', 'c'])
  })
})

describe('upload check', () => {
  it('accepts only what the backend loads', () => {
    for (const n of ['a.json', 'A.MD', 'x.txt', 'p.tex', 'q.pdf']) expect(isUploadable(n)).toBe(true)
    for (const n of ['a.latex', 'a.docx', 'noext', '.md', 'a.']) expect(isUploadable(n)).toBe(false)
  })
})

describe('parseSse', () => {
  const ev = (seq: number) => JSON.stringify({ v: 1, session_id: 'r', seq, type: 'ingest_done', data: { files: 1, chunks: 2, failed: 0 } })
  it('returns complete events and keeps the unfinished rest', () => {
    const { events, rest } = parseSse(`data: ${ev(0)}\n\n: keep-alive\n\ndata: ${ev(1)}\n\ndata: {"v":1,"ty`)
    expect(events.map((e) => e.seq)).toEqual([0, 1])
    expect(rest).toBe('data: {"v":1,"ty')
  })
  it('works across chunk boundaries and CRLF, and skips broken json', () => {
    let buf = `data: ${ev(0)}\r\n`
    expect(parseSse(buf).events).toHaveLength(0)
    buf += `\r\ndata: not json\r\n\r\n`
    const out = parseSse(buf)
    expect(out.events.map((e) => e.seq)).toEqual([0])
    expect(out.rest).toBe('')
  })
})

describe('feed mock helpers', () => {
  const r: MockResult = { folder: 'data/mock/20261025-101500', prompt: 'p1.md', expected: 'EXPECTED.txt', files: [{ name: 'a.json', kind: 'json', supported: true }, { name: 'b.yaml', kind: 'yaml', supported: false }, { name: 'c.md', kind: 'md', supported: true }] }
  it('clamps to a whole percent, default when empty or junk', () => {
    expect(clampPercent('45')).toBe(45)
    expect(clampPercent('150')).toBe(100)
    expect(clampPercent('-5')).toBe(0)
    expect(clampPercent('12.6')).toBe(13)
    expect(clampPercent('')).toBe(30)
    expect(clampPercent('abc')).toBe(30)
  })
  it('picks supported files and the folder stamp', () => {
    expect(pickSupported(r.files)).toEqual(['a.json', 'c.md'])
    expect(mockFolderName('data/mock/20261025-101500')).toBe('20261025-101500')
    expect(mockFolderName('data/mock/20261025-101500/')).toBe('20261025-101500')
  })
  it('summarises the run in one line', () => {
    const s = mockSummary(r)
    expect(s.tone).toBe('ok')
    expect(s.text).toContain('data/mock/20261025-101500')
    expect(s.text).toContain('p1.md')
    expect(s.text).toContain('3 files generated, 1 skipped as unsupported')
    expect(s.text).toContain('EXPECTED.txt is in the folder')
    expect(mockSummary({ ...r, files: [r.files[1]] }).tone).toBe('bad')
  })
})

describe('sourceAges', () => {
  const now = new Date('2026-10-28T12:00:00Z')
  const mk = (name: string, last_indexed: string | null, stale = false) => ({ name, last_indexed, stale }) as LiveSource
  it('lists days since last indexed, oldest first, and skips never-indexed sources', () => {
    const rows = sourceAges([mk('new', '2026-10-28T00:00:00Z'), mk('old', '2026-10-18T12:00:00Z', true), mk('never', null)], now)
    expect(rows).toEqual([{ name: 'old', days: 10, stale: true }, { name: 'new', days: 0.5, stale: false }])
  })
})
