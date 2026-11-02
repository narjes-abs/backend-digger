import { describe, expect, it } from 'vitest'
import type { VectorPoint } from '../../../../../api/dev-real'
import type { DupDoc } from './duplicate-rule'
import { chunkDups, chunkLabel, chunkPercent, chunkPlan, chunkPlanSize, isExactChunk } from './chunk-dups'
import { duplicateChunkIds } from './to-scatter'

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

describe('one row per extra copy (the counts agree)', () => {
  // three documents hold the same chunk: X (first indexed), Y, Z. The map lists all three pairs.
  const X = pt('x', 'a/x.md', '2026-01-01', 0), Y = pt('y', 'b/x.md', '2026-01-02', 0), Z = pt('z', 'c/x.md', '2026-01-03', 0)
  const THREE = { points: [X, Y, Z], duplicates: [{ a: 'x', b: 'y', cosine: 1 }, { a: 'x', b: 'z', cosine: 1 }, { a: 'y', b: 'z', cosine: 1 }] }

  it('a chunk with 3 copies is 2 rows (x stays), not 3 pair rows', () => {
    const rows = chunkDups(THREE)
    expect(rows.map((r) => [r.keepId, r.dropId]).sort()).toEqual([['x', 'y'], ['x', 'z']])
    expect(chunkPlanSize(chunkPlan(rows))).toBe(2) // Apply says what the list says
  })
  it('chunks with a near-copy = rows + chunks that stay, for any shape of pairs', () => {
    const rows = chunkDups(THREE)
    const withCopy = duplicateChunkIds(THREE).size
    expect(withCopy).toBe(3)
    expect(withCopy - rows.length).toBe(1) // chunks that stay
  })
  it('a pair listed in both directions, or twice, is one row', () => {
    const two = { points: [X, Y], duplicates: [{ a: 'x', b: 'y', cosine: 1 }, { a: 'y', b: 'x', cosine: 1 }, { a: 'x', b: 'y', cosine: 1 }] }
    expect(chunkDups(two)).toHaveLength(1)
  })
  it('no row keeps a chunk that another row removes, and no chunk is in two rows as the removed one', () => {
    // a chain: only x-y and y-z are listed (x-z is not)
    const chain = { points: [X, Y, Z], duplicates: [{ a: 'x', b: 'y', cosine: 1 }, { a: 'y', b: 'z', cosine: 1 }] }
    const rows = chunkDups(chain)
    const dropped = new Set(rows.map((r) => r.dropId))
    expect(dropped.size).toBe(rows.length)
    expect(rows.every((r) => !dropped.has(r.keepId))).toBe(true)
    expect(rows.map((r) => r.dropId)).toEqual(['y']) // z stays: it is not listed as a copy of a chunk that stays
  })
  it('keeps the closest surviving copy', () => {
    const rows = chunkDups({ points: [X, Y, Z], duplicates: [{ a: 'x', b: 'z', cosine: 0.98 }, { a: 'y', b: 'z', cosine: 1 }, { a: 'x', b: 'y', cosine: 0.97 }] })
    // x stays; y is a close copy of x; z: y is not a survivor, so z keeps x
    expect(rows.map((r) => [r.dropId, r.keepId])).toContainEqual(['z', 'x'])
  })
  it('a pair that touches a document already offered whole is not a row, the others still are', () => {
    const W = pt('w', 'd/x.md', '2026-01-04', 0)
    const covered: DupDoc = { docId: 'd', docName: 'd/x.md', dupShare: 1, of: 'a/x.md', ofId: 'a', chunks: 1 }
    const rows = chunkDups({ points: [X, Y, Z, W], duplicates: [...THREE.duplicates, { a: 'x', b: 'w', cosine: 1 }] }, [covered])
    expect(rows.every((r) => r.dropId !== 'w' && r.keepId !== 'w')).toBe(true)
    // d/x.md and a/x.md are covered, so the pairs with x and w are out; only y-z (b/x.md, c/x.md) is left
    expect(rows.map((r) => [r.keepId, r.dropId])).toEqual([['y', 'z']])
  })
  it('any ticked subset runs in full: Apply never says fewer than the rows ticked', () => {
    // 6 documents, 5 chunks each, copies spread in clusters of 1-6 across documents
    const points: VectorPoint[] = [], duplicates: Array<{ a: string; b: string; cosine: number }> = []
    for (let c = 0; c < 5; c++) {
      const ids: string[] = []
      for (let d = 0; d < 6; d++) {
        if ((c + d) % (c + 2) === 0 || d === 0) { const id = `p${d}:${c}`; points.push(pt(id, `doc${d}/f.md`, `2026-01-0${d + 1}`, c)); ids.push(id) }
      }
      ids.forEach((a, i) => ids.slice(i + 1).forEach((b, j) => duplicates.push({ a, b, cosine: (i + j) % 3 === 0 ? 0.98 : 1 })))
    }
    const map = { points, duplicates }
    const rows = chunkDups(map)
    expect(rows.length).toBeGreaterThan(3)
    const stayers = new Set(duplicateChunkIds(map)); for (const r of rows) stayers.delete(r.dropId)
    expect(stayers.size).toBe(duplicateChunkIds(map).size - rows.length) // every row removes a different chunk
    expect(rows.every((r) => stayers.has(r.keepId))).toBe(true) // and what it keeps stays
    for (const a of stayers) for (const b of stayers) expect(map.duplicates.some((d) => d.a === a && d.b === b)).toBe(false) // nothing is left that a row could still remove
    let seed = 7
    for (let t = 0; t < 40; t++) {
      const subset = rows.filter(() => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 8) % 2 === 0)
      expect(chunkPlanSize(chunkPlan(subset))).toBe(subset.length)
    }
  })
})
