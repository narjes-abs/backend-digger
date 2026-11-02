import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import type { DupDoc } from './duplicate-rule'
import { pairLabels } from './dup-list'

/** One extra copy: `drop` is a chunk with a near-copy in another document, `keep` is the surviving copy it matches best. `drop` is removed (exact copy) or folded into `keep` (close copy). One row per `drop` chunk. */
export interface ChunkDup {
  /** stable row key (the drop chunk's id: it is in one row only) */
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
 * One row per EXTRA COPY: a chunk that has a near-copy in another document and is not the copy that stays.
 *
 * The map lists pairs, and a chunk with k copies is in k(k-1)/2 of them, so pairs are not what the owner can act on.
 * Chunks are taken first-indexed first: a chunk with no near-copy among the survivors so far stays (it is a "kept
 * copy"); every other chunk becomes a row pointing at its closest surviving copy. So no row's `keep` is ever removed,
 * a row never depends on another, any ticked subset runs in full, and nothing is left over (no two survivors are
 * near-copies of each other). Rows + kept copies = the chunks that have a near-copy in another document.
 *
 * Left out: same-document pairs, unknown chunks, and pairs that touch a document already offered as a whole-document
 * duplicate (acting on the document covers them). Exact copies first, then closest first.
 */
export function chunkDups(map: Pick<VectorMap, 'points' | 'duplicates'>, dupDocs: readonly DupDoc[] = []): ChunkDup[] {
  const byId = new Map(map.points.map((p) => [p.id, p]))
  const covered = new Set(dupDocs.flatMap((d) => [d.docName, d.of]))
  const partners = new Map<string, Array<{ id: string; cosine: number }>>()
  const link = (from: string, to: string, cosine: number) => { const l = partners.get(from); if (l) l.push({ id: to, cosine }); else partners.set(from, [{ id: to, cosine }]) }
  for (const { a, b, cosine } of map.duplicates) {
    const pa = byId.get(a), pb = byId.get(b)
    if (!pa || !pb || !pa.source || !pb.source || pa.source === pb.source) continue
    if (covered.has(pa.source) || covered.has(pb.source)) continue
    link(a, b, cosine)
    link(b, a, cosine)
  }
  const order = [...partners.keys()].map((id) => byId.get(id)!).sort((x, y) => (firstIndexed(x, y) ? -1 : 1))
  const stays = new Set<string>()
  const out: ChunkDup[] = []
  for (const drop of order) {
    let best: { id: string; cosine: number } | undefined
    for (const c of partners.get(drop.id)!) if (stays.has(c.id) && (!best || c.cosine > best.cosine || (c.cosine === best.cosine && c.id < best.id))) best = c
    if (!best) { stays.add(drop.id); continue }
    const keep = byId.get(best.id)!
    out.push({ key: drop.id, keepId: keep.id, dropId: drop.id, keepName: keep.source!, dropName: drop.source!,
      keepIndex: keep.chunk_index ?? null, dropIndex: drop.chunk_index ?? null, cosine: best.cosine })
  }
  return out.sort((x, y) => chunkPercent(y) - chunkPercent(x) || y.cosine - x.cosine || x.key.localeCompare(y.key))
}

export interface ChunkPlan {
  /** exact copies: the drop chunk is deleted */
  remove: ChunkDup[]
  /** close copies: the drop chunk's text joins the keep chunk, then it is deleted */
  merge: ChunkDup[]
}

/** What the ticked chunk rows do, in list order. Rows made by `chunkDups` never conflict, so every ticked row runs (the count of the Apply button is the count of ticked rows). A hand-built row is still left out when an earlier row already took one of its chunks, or when its drop chunk already received a merged text. */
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
