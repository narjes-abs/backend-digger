import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import type { DupDoc } from './duplicate-rule'
import { pairLabels } from './dup-list'

/** Two near-identical chunks of different documents. `keep` is the copy indexed first; `drop` is removed (exact copy) or folded into `keep` (close copy). */
export interface ChunkDup {
  /** stable row key */
  key: string
  keepId: string
  dropId: string
  keepName: string
  dropName: string
  keepIndex: number | null
  dropIndex: number | null
  cosine: number
}

/** Below this the texts differ: removing one would lose the difference, so the suggestion is a merge. */
export const EXACT_COSINE = 0.9995

export const isExactChunk = (c: ChunkDup): boolean => c.cosine >= EXACT_COSINE

/** 100 only for an exact copy; a close copy is rounded down so "99%" never reads as "100%". */
export const chunkPercent = (c: ChunkDup): number => (isExactChunk(c) ? 100 : Math.min(99, Math.floor(c.cosine * 100)))

const firstIndexed = (a: VectorPoint, b: VectorPoint): boolean => {
  const ta = a.indexed_at ?? '', tb = b.indexed_at ?? ''
  return ta !== tb ? ta < tb : a.id <= b.id
}

/**
 * Chunk pairs of the map that are near-duplicates across documents, except the ones that belong to a document already
 * offered as a whole-document duplicate (acting on the document covers them). Exact copies first, then closest first.
 */
export function chunkDups(map: Pick<VectorMap, 'points' | 'duplicates'>, dupDocs: readonly DupDoc[] = []): ChunkDup[] {
  const byId = new Map(map.points.map((p) => [p.id, p]))
  const covered = new Set(dupDocs.flatMap((d) => [d.docName, d.of]))
  const out: ChunkDup[] = []
  for (const { a, b, cosine } of map.duplicates) {
    const pa = byId.get(a), pb = byId.get(b)
    if (!pa || !pb || !pa.source || !pb.source || pa.source === pb.source) continue
    if (covered.has(pa.source) || covered.has(pb.source)) continue
    const [keep, drop] = firstIndexed(pa, pb) ? [pa, pb] : [pb, pa]
    out.push({ key: `${keep.id}|${drop.id}`, keepId: keep.id, dropId: drop.id, keepName: keep.source!, dropName: drop.source!,
      keepIndex: keep.chunk_index ?? null, dropIndex: drop.chunk_index ?? null, cosine })
  }
  return out.sort((x, y) => chunkPercent(y) - chunkPercent(x) || y.cosine - x.cosine || x.key.localeCompare(y.key))
}

export interface ChunkPlan {
  /** exact copies: the drop chunk is deleted */
  remove: ChunkDup[]
  /** close copies: the drop chunk's text joins the keep chunk, then it is deleted */
  merge: ChunkDup[]
}

/** What the ticked chunk rows do, in list order. A pair is left out when an earlier pair already took one of its chunks, or when its drop chunk already received a merged text. */
export function chunkPlan(rows: readonly ChunkDup[]): ChunkPlan {
  const plan: ChunkPlan = { remove: [], merge: [] }
  const gone = new Set<string>()
  const merged = new Set<string>() // keep chunks that received a text: deleting one later would lose what was folded in
  for (const c of rows) {
    if (gone.has(c.keepId) || gone.has(c.dropId) || merged.has(c.dropId)) continue
    gone.add(c.dropId)
    if (!isExactChunk(c)) merged.add(c.keepId)
    ;(isExactChunk(c) ? plan.remove : plan.merge).push(c)
  }
  return plan
}

/** Pairs per preview call and per job item: one batch is one `chunks` item of the duplicates job (the API takes at most 100). */
export const CHUNK_BATCH = 100

export const chunkPlanSize = (p: ChunkPlan): number => p.remove.length + p.merge.length

const where = (name: string, index: number | null) => (index === null ? name : `${name} #${index}`)

/** `a/…/x.json #3 ≈ b/…/x.json #7`: the two sides of a row, with the chunk positions. */
export function chunkLabel(c: ChunkDup): string {
  const [k, d] = pairLabels(c.keepName, c.dropName)
  return `${where(k, c.keepIndex)} ≈ ${where(d, c.dropIndex)}`
}
