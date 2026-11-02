import { describe, expect, it } from 'vitest'
import type { VectorPoint } from '../../../../../api/dev-real'
import { duplicateDocs, uniqueChunks } from './duplicate-rule'

const pt = (id: string, source: string | null): VectorPoint => ({
  id, x: 0, y: 0, source, type: null, team: null, status: null, api_key: null, indexed_at: null, snippet: '',
})
const docs = [{ id: 'd1', name: 'a.md' }, { id: 'd2', name: 'b.md' }, { id: 'd3', name: 'c.md' }]

describe('duplicateDocs', () => {
  it('offers a document when at least 80% of its chunks duplicate one other document', () => {
    const points = [...[1, 2, 3, 4, 5].map((i) => pt(`b${i}`, 'b.md')), ...[1, 2, 3, 4, 5, 6].map((i) => pt(`a${i}`, 'a.md'))]
    const dups = [1, 2, 3, 4].map((i) => ({ a: `b${i}`, b: `a${i}` })) // 4 of 5 chunks of b.md
    expect(duplicateDocs(points, dups, docs)).toEqual([{ docId: 'd2', docName: 'b.md', dupShare: 0.8, of: 'a.md', ofId: 'd1', chunks: 5 }])
  })
  it('stays silent below the share', () => {
    const points = [pt('a1', 'a.md'), pt('a2', 'a.md'), pt('b1', 'b.md'), pt('b2', 'b.md')]
    expect(duplicateDocs(points, [{ a: 'a1', b: 'b1' }], docs)).toEqual([])
  })
  it('does not add shares across different other documents', () => {
    const points = [pt('a1', 'a.md'), pt('a2', 'a.md'), pt('b1', 'b.md'), pt('c1', 'c.md')]
    const dups = [{ a: 'a1', b: 'b1' }, { a: 'a2', b: 'c1' }]
    expect(duplicateDocs(points, dups, docs).map((d) => d.docName)).toEqual(['b.md', 'c.md'])
  })
  it('counts a chunk once and ignores pairs inside one document', () => {
    const points = [pt('a1', 'a.md'), pt('a2', 'a.md'), pt('b1', 'b.md'), pt('b2', 'b.md')]
    const dups = [{ a: 'a1', b: 'b1' }, { a: 'a1', b: 'b2' }, { a: 'a1', b: 'a2' }]
    const out = duplicateDocs(points, dups, docs)
    expect(out.find((d) => d.docName === 'a.md')).toBeUndefined() // a.md: only a1 of 2
  })
  it('two documents that copy each other are one row, not two', () => {
    const points = [pt('a1', 'a.md'), pt('a2', 'a.md'), pt('b1', 'b.md'), pt('b2', 'b.md')]
    const dups = [{ a: 'a1', b: 'b1' }, { a: 'a2', b: 'b2' }, { a: 'b1', b: 'a1' }] // a.md and b.md are 100% each other
    const out = duplicateDocs(points, dups, docs)
    expect(out).toHaveLength(1)
    expect(out[0].docName).toBe('a.md') // same share and size: the name decides, one row either way
  })
  it('of two documents that copy each other, the row is the one that is more of a copy', () => {
    const points = [...[1, 2, 3, 4, 5].map((i) => pt(`a${i}`, 'a.md')), ...[1, 2, 3, 4].map((i) => pt(`b${i}`, 'b.md'))]
    const dups = [1, 2, 3, 4].map((i) => ({ a: `a${i}`, b: `b${i}` })) // b.md: 4 of 4; a.md: 4 of 5
    expect(duplicateDocs(points, dups, docs).map((d) => d.docName)).toEqual(['b.md'])
  })
  it('skips chunks without a known document and ambiguous names', () => {
    const points = [pt('x1', null), pt('a1', 'a.md'), pt('z1', 'unknown.md')]
    expect(duplicateDocs(points, [{ a: 'x1', b: 'a1' }, { a: 'z1', b: 'a1' }], docs)).toEqual([])
    const twin = [{ id: 'd1', name: 'a.md' }, { id: 'd9', name: 'a.md' }, { id: 'd2', name: 'b.md' }]
    expect(duplicateDocs([pt('a1', 'a.md'), pt('b1', 'b.md')], [{ a: 'a1', b: 'b1' }], twin).map((d) => d.docName)).toEqual([]) // a.md is ambiguous, so nothing is offered
  })
})

describe('uniqueChunks', () => {
  it('counts the chunks that would be lost', () => {
    expect(uniqueChunks({ docId: 'a', docName: 'a', of: 'b', ofId: 'b', chunks: 10, dupShare: 0.8 })).toBe(2)
    expect(uniqueChunks({ docId: 'a', docName: 'a', of: 'b', ofId: 'b', chunks: 4, dupShare: 1 })).toBe(0)
  })
})
