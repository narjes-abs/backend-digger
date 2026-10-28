import { describe, expect, it } from 'vitest'
import { docTime, docsInRange, emptyText, failedInRange, feedsInRange, parseRange, rangeLine, sourcesInRange } from './ingest-range'
import type { LiveDocument, LiveSource } from '../../../../api/ingest-types'
import type { Feed } from '../../../../api/dev-types'
import type { IngestFailed } from '../../../../api/dev-real'

const NOW = Date.parse('2026-10-28T12:00:00Z')
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const doc = (id: string, h: number | null, over: Partial<LiveDocument> = {}): LiveDocument => ({
  id, name: `${id}.md`, source: 'S', source_id: 's1', type: 'md', size: 1, chunks: 2, status: 'indexed', updated_at: h === null ? null : ago(h), error: null, last_run_id: null, ...over,
})
const src = (id: string): LiveSource => ({ id, kind: 'file_upload', name: id, documents: 9, chunks: 99, failed: 0, stale_docs: 0, stale: false, status: 'indexed', last_indexed: ago(1000) })

describe('page time range', () => {
  it('parses the param, default All', () => {
    expect(parseRange('7d')).toBe('7d')
    expect(parseRange('x')).toBe('all')
    expect(parseRange(null)).toBe('all')
  })
  it('keeps documents by updated_at; no date is only in All', () => {
    const docs = [doc('a', 1), doc('b', 30), doc('c', 24 * 8), doc('d', null)]
    expect(docsInRange(docs, '24h', NOW).map((d) => d.id)).toEqual(['a'])
    expect(docsInRange(docs, '7d', NOW).map((d) => d.id)).toEqual(['a', 'b'])
    expect(docsInRange(docs, 'all', NOW)).toHaveLength(4)
  })
  it('counts a failed file by its failure time, like the Failures tab', () => {
    const docs = [doc('f', null, { status: 'failed', failed_at: ago(2) }), doc('g', null, { status: 'failed', failed_at: ago(100) }), doc('h', 1, { status: 'failed', failed_at: ago(2) })]
    expect(docsInRange(docs, '24h', NOW).map((d) => d.id)).toEqual(['f', 'h'])
    expect(docsInRange(docs, '7d', NOW).map((d) => d.id)).toEqual(['f', 'g', 'h'])
    expect(docTime(doc('i', 5, { failed_at: ago(1) }))).toBe(ago(5))
  })
  it('recomputes sources from in-range documents and drops empty ones', () => {
    const docs = docsInRange([doc('a', 1), doc('b', 30, { status: 'failed' }), doc('c', 1, { source_id: 's2' }), doc('d', 500, { source_id: 's3' })], '7d', NOW)
    const out = sourcesInRange([src('s1'), src('s2'), src('s3')], docs, '7d')
    expect(out.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(out[0]).toMatchObject({ documents: 2, chunks: 4, failed: 1, status: 'failed', last_indexed: ago(1) })
    expect(sourcesInRange([src('s1')], [], 'all')).toHaveLength(1)
  })
  it('filters feeds by started_at and failed rows by time', () => {
    const feed = (run_id: string, h: number) => ({ run_id, started_at: ago(h) }) as Feed
    expect(feedsInRange([feed('x', 2), feed('y', 100)], '24h', NOW).map((f) => f.run_id)).toEqual(['x'])
    const data = { errors: [{ at: ago(2) }, { at: ago(100) }], flags: [{ at: ago(200) }] } as unknown as IngestFailed
    const out = failedInRange(data, '24h', NOW)
    expect([out.errors.length, out.flags.length]).toEqual([1, 0])
    expect(failedInRange(data, 'all', NOW)).toBe(data)
  })
  it('words the line and the empty state', () => {
    expect(rangeLine('7d', 3, 12)).toBe('Showing the last 7 days: 3 of 12 documents')
    expect(emptyText('7d', 'No documents yet.')).toBe('Nothing in this range.')
    expect(emptyText('all', 'No documents yet.')).toBe('No documents yet.')
  })
})
