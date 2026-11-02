import { describe, expect, it } from 'vitest'
import type { ChunkDup } from './chunk-dups'
import type { DupDoc } from './duplicate-rule'
import { visibleDuplicates } from './duplicate-rows'

const doc = (id: string, of: string): DupDoc => ({ docId: id, docName: `${id}.md`, dupShare: 1, of: `${of}.md`, ofId: of, chunks: 3 })
const chunk = (keep: string, drop: string): ChunkDup => ({ key: drop, keepId: keep, dropId: drop, keepName: 'a', dropName: 'b', keepIndex: 0, dropIndex: 0, cosine: 1 })

describe('visibleDuplicates', () => {
  it('total is documents plus chunks, the one number of the heading, the All count and the tile', () => {
    const r = visibleDuplicates([doc('b', 'a')], [chunk('k', 'c1'), chunk('k', 'c2')])
    expect([r.docs.length, r.chunks.length, r.total]).toEqual([1, 2, 3])
  })
  it('rows already removed by the duplicates job leave at once', () => {
    const r = visibleDuplicates([doc('b', 'a'), doc('d', 'c')], [chunk('k', 'c1'), chunk('k', 'c2')], new Set(['a']), new Set(['c2']))
    expect([r.docs.map((x) => x.docId), r.chunks.map((x) => x.dropId), r.total]).toEqual([['d'], ['c1'], 2])
  })
})
