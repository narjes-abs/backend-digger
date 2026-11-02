import type { VectorPoint } from '../../../../../api/dev-real'

/** A whole document that is (almost) a copy of another one, so removing it loses nothing. */
export interface DupDoc {
  docId: string
  docName: string
  /** share (0..1) of this document's chunks that are near-duplicates of chunks in `of` */
  dupShare: number
  /** name of the other document it duplicates */
  of: string
  /** id of that other document */
  ofId: string
  /** number of chunks of this document on the map */
  chunks: number
}

export const DUP_DOC_SHARE = 0.8

/**
 * Documents that are at least `minShare` near-duplicates of ONE other document.
 * A map point belongs to the document whose name equals `point.source`.
 * A name shared by two documents is ambiguous and never offered. One row per pair of documents, even when each copies the other. Biggest share first.
 */
export function duplicateDocs(
  points: VectorPoint[],
  duplicates: Array<{ a: string; b: string }>,
  docs: Array<{ id: string; name: string }>,
  minShare = DUP_DOC_SHARE,
): DupDoc[] {
  const nameCount = new Map<string, number>()
  for (const d of docs) nameCount.set(d.name, (nameCount.get(d.name) ?? 0) + 1)
  const idOf = new Map(docs.filter((d) => nameCount.get(d.name) === 1).map((d) => [d.name, d.id]))
  const docOfPoint = new Map<string, string>()
  const total = new Map<string, number>()
  for (const p of points) {
    if (!p.source || !idOf.has(p.source)) continue
    docOfPoint.set(p.id, p.source)
    total.set(p.source, (total.get(p.source) ?? 0) + 1)
  }
  // doc -> other doc -> chunk ids of doc that have a partner in the other doc
  const hits = new Map<string, Map<string, Set<string>>>()
  const note = (chunk: string, doc: string, other: string) => {
    const byOther = hits.get(doc) ?? new Map<string, Set<string>>()
    const set = byOther.get(other) ?? new Set<string>()
    set.add(chunk)
    byOther.set(other, set)
    hits.set(doc, byOther)
  }
  for (const { a, b } of duplicates) {
    const da = docOfPoint.get(a), db = docOfPoint.get(b)
    if (!da || !db || da === db) continue
    note(a, da, db)
    note(b, db, da)
  }
  const out: DupDoc[] = []
  for (const [doc, byOther] of hits) {
    const n = total.get(doc) ?? 0
    let best: { of: string; count: number } | undefined
    for (const [other, set] of byOther) {
      if (!best || set.size > best.count || (set.size === best.count && other < best.of)) best = { of: other, count: set.size }
    }
    if (!best || n === 0) continue
    const share = best.count / n
    if (share >= minShare) out.push({ docId: idOf.get(doc)!, docName: doc, dupShare: share, of: best.of, ofId: idOf.get(best.of)!, chunks: n })
  }
  return onePerPair(out).sort((x, y) => y.dupShare - x.dupShare || x.docName.localeCompare(y.docName))
}

/** Two documents that copy each other (both over the share) are one pair, so one row: the one that is more of a copy, then the smaller document (a merge keeps the larger), then the name. */
function onePerPair(rows: DupDoc[]): DupDoc[] {
  const best = new Map<string, DupDoc>()
  for (const r of rows) {
    const key = [r.docId, r.ofId].sort().join('|')
    const cur = best.get(key)
    if (!cur || r.dupShare > cur.dupShare || (r.dupShare === cur.dupShare && (r.chunks < cur.chunks || (r.chunks === cur.chunks && r.docName < cur.docName)))) best.set(key, r)
  }
  return [...best.values()]
}

/** Chunks of the document that have no near-duplicate partner in the other document (lost when it is removed). */
export const uniqueChunks = (d: DupDoc): number => d.chunks - Math.round(d.dupShare * d.chunks)
