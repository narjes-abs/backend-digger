import { describe, expect, it } from 'vitest'
import type { VectorPoint } from '../../../../../api/dev-real'
import type { DupDoc } from './duplicate-rule'
import { chunkDups, chunkLabel, chunkPercent, chunkPlan, isExactChunk } from './chunk-dups'

const pt = (id: string, source: string, at: string, idx = 0): VectorPoint =>
  ({ id, x: 0, y: 0, source, type: null, team: null, status: null, api_key: null, indexed_at: at, snippet: '', chunk_index: idx })
const POINTS = [pt('a:0', 'a/x.md', '2026-01-01', 0), pt('b:0', 'b/x.md', '2026-01-02', 4), pt('c:0', 'c/y.md', '2026-01-03', 1), pt('a:1', 'a/x.md', '2026-01-01', 1)]

describe('chunk duplicates', () => {
  it('keeps the copy indexed first and drops the later one', () => {
    const [c] = chunkDups({ points: POINTS, duplicates: [{ a: 'b:0', b: 'a:0', cosine: 1 }] })
    expect([c.keepId, c.dropId]).toEqual(['a:0', 'b:0'])
    expect(isExactChunk(c)).toBe(true)
    expect(chunkLabel(c)).toBe('a/x.md #0 ≈ b/x.md #4')
  })
  it('never rounds a close copy up to 100%', () => {
    const [c] = chunkDups({ points: POINTS, duplicates: [{ a: 'a:0', b: 'c:0', cosine: 0.9996 - 0.001 }] })
    expect(isExactChunk(c)).toBe(false)
    expect(chunkPercent(c)).toBe(99)
  })
  it('leaves out same-document pairs, unknown chunks and documents already offered as whole duplicates', () => {
    const dupDoc: DupDoc = { docId: 'c', docName: 'c/y.md', dupShare: 1, of: 'a/x.md', ofId: 'a', chunks: 1 }
    const dups = [{ a: 'a:0', b: 'a:1', cosine: 1 }, { a: 'a:0', b: 'zz:0', cosine: 1 }, { a: 'a:0', b: 'c:0', cosine: 1 }, { a: 'a:0', b: 'b:0', cosine: 1 }]
    expect(chunkDups({ points: POINTS, duplicates: dups }, [dupDoc])).toHaveLength(0)
    expect(chunkDups({ points: POINTS, duplicates: dups })).toHaveLength(2)
  })
  it('lists exact copies first', () => {
    const rows = chunkDups({ points: POINTS, duplicates: [{ a: 'a:0', b: 'c:0', cosine: 0.98 }, { a: 'a:0', b: 'b:0', cosine: 1 }] })
    expect(rows.map((r) => r.dropId)).toEqual(['b:0', 'c:0'])
  })
  it('plans remove for exact and merge for close, and skips a pair whose chunk is already taken', () => {
    const rows = chunkDups({ points: POINTS, duplicates: [{ a: 'a:0', b: 'b:0', cosine: 1 }, { a: 'a:0', b: 'c:0', cosine: 0.98 }, { a: 'b:0', b: 'c:0', cosine: 1 }] })
    const plan = chunkPlan(rows)
    expect(plan.remove.map((r) => r.dropId)).toEqual(['b:0'])
    expect(plan.merge.map((r) => r.dropId)).toEqual(['c:0'])
  })
  it('does not delete a chunk that already received a merged text', () => {
    const rows = [
      { key: '1', keepId: 'b:0', dropId: 'c:0', keepName: 'b', dropName: 'c', keepIndex: 0, dropIndex: 0, cosine: 0.98 },
      { key: '2', keepId: 'a:0', dropId: 'b:0', keepName: 'a', dropName: 'b', keepIndex: 0, dropIndex: 0, cosine: 1 },
    ]
    const plan = chunkPlan(rows)
    expect(plan.merge).toHaveLength(1)
    expect(plan.remove).toHaveLength(0)
  })
})
