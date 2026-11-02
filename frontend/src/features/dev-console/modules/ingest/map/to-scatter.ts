/** Pure mapping from the vector-map payload (GET /vectors/map) to the props of the design-system ScatterMap. */
import { seriesColor } from '../../../../../design-system'
import type { ScatterGroup, ScatterPoint, ScatterStatus, ScatterType } from '../../../../../design-system'
import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import type { ChunkFlag } from '../../../../../api/ingest-api'
import { flagKey } from './flagged-list'

export const TOP_LEVEL = 'top-level files'
/** Most points drawn; above it the map is sampled (every duplicate and flagged chunk stays). */
export const MAX_POINTS = 5000

// Colour slots of `seriesColor` whose hues stay clear of the red, amber and pink status colours (same as the demo).
const SLOTS = [0, 2, 3, 5, 7, 8, 10]
const slotOf = (i: number) => (i < SLOTS.length ? SLOTS[i] : 11 + (i - SLOTS.length))

export const SCATTER_STATUSES: ScatterStatus[] = [
  { id: 'failed', label: 'failed', colour: 'var(--status-failed)', hollow: true },
  { id: 'flagged', label: 'flagged', colour: 'var(--status-flagged)' }, // held-out chunks have no vector: each gets a stand-in dot beside a neighbour (see flagDots)
  { id: 'duplicate', label: 'duplicate ≥97%', colour: 'var(--status-duplicate)' },
]

/** Folder of a source: its first path segment, else "top-level files". */
export function folderOf(source: string | null): string {
  const s = (source ?? '').replace(/^\/+/, '')
  const i = s.indexOf('/')
  return i > 0 ? s.slice(0, i) : TOP_LEVEL
}

/** File type: the extension of the source, else the chunk's metadata type, else "other". */
export function typeOf(p: Pick<VectorPoint, 'source' | 'type'>): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(p.source ?? '')
  return (m ? m[1] : p.type ?? '').toLowerCase() || 'other'
}

export interface ScatterInput {
  map: Pick<VectorMap, 'points' | 'duplicates'>
  /** chunks the safety scan flagged (file + chunk_index + rule); a chunk is flagged only when one of these names it */
  flags?: ReadonlyArray<ChunkFlag>
  /** file names (sources) whose document failed */
  failedSources: ReadonlySet<string>
}

/** The flags that name each chunk of the map, by chunk id. A flag with chunk_index null names every chunk of its file (the pipeline always sets an index, so such rows are rare). */
export function flagsByChunk(points: ReadonlyArray<Pick<VectorPoint, 'id' | 'source' | 'chunk_index'>>, flags: ReadonlyArray<ChunkFlag>): Map<string, ChunkFlag[]> {
  const byFile = new Map<string, ChunkFlag[]>()
  for (const f of flags) { const a = byFile.get(f.file); if (a) a.push(f); else byFile.set(f.file, [f]) }
  const out = new Map<string, ChunkFlag[]>()
  for (const p of points) {
    const list = byFile.get(p.source ?? '')
    if (!list) continue
    const hit = list.filter((f) => f.chunk_index === null || f.chunk_index === p.chunk_index)
    if (hit.length) out.set(p.id, hit)
  }
  return out
}

/** Chunks that are near-copies of a chunk of ANOTHER document (one chunk is counted once, however many pairs it is in). The "duplicate" chip and the Near-duplicates tile both count these. */
export function duplicateChunkIds(map: Pick<VectorMap, 'points' | 'duplicates'>): Set<string> {
  const sourceById = new Map(map.points.map((p) => [p.id, p.source]))
  const dup = new Set<string>()
  for (const d of map.duplicates) {
    const a = sourceById.get(d.a), b = sourceById.get(d.b)
    if (a === undefined || b === undefined || a === b) continue // same document, or a pair with a missing chunk
    dup.add(d.a); dup.add(d.b)
  }
  return dup
}

/** Status of each chunk: failed (its document failed) > flagged (the scan flagged this chunk) > duplicate (near-copy of a chunk of ANOTHER document) > healthy (undefined). */
export function statusesOf({ map, flags = [], failedSources }: ScatterInput): Map<string, string> {
  const dup = duplicateChunkIds(map)
  const flagged = flagsByChunk(map.points, flags)
  const out = new Map<string, string>()
  for (const p of map.points) {
    const st = failedSources.has(p.source ?? '') ? 'failed' : flagged.has(p.id) ? 'flagged' : dup.has(p.id) ? 'duplicate' : null
    if (st) out.set(p.id, st)
  }
  return out
}

/** Keep every chunk that has a status, then a fair share per document (round robin over documents, in id order) of the rest, up to `max` in all. */
export function samplePoints(points: VectorPoint[], keep: ReadonlySet<string>, max = MAX_POINTS): VectorPoint[] {
  if (points.length <= max) return points
  const kept = points.filter((p) => keep.has(p.id))
  const room = Math.max(0, max - kept.length)
  const byDoc = new Map<string, VectorPoint[]>()
  for (const p of points) if (!keep.has(p.id)) { const k = p.source ?? ''; const a = byDoc.get(k); if (a) a.push(p); else byDoc.set(k, [p]) }
  const lists = [...byDoc.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, l]) => l)
  const take = new Set<string>()
  for (let round = 0; take.size < room && lists.some((l) => l.length > round); round++) {
    for (const l of lists) { if (take.size >= room) break; if (round < l.length) take.add(l[round].id) }
  }
  return points.filter((p) => keep.has(p.id) || take.has(p.id))
}

/** Id prefix of the stand-in dot of a flagged chunk. */
export const FLAG_DOT = 'flag:'

/** Share of the map's width a stand-in dot sits away from its neighbour. */
const FLAG_OFFSET = 0.012

/**
 * One amber dot per flagged chunk. A held-out chunk has no vector, so it is drawn beside the chunk of the same file with the
 * nearest chunk number, slightly shifted. Nothing is added to the search index. A file with no indexed chunk gets no dot (it stays in the list), and a flag whose chunk already has a dot adds none.
 */
export function flagDots(points: ReadonlyArray<VectorPoint>, flags: ReadonlyArray<ChunkFlag>): ScatterPoint[] {
  if (!flags.length || !points.length) return []
  const byFile = new Map<string, VectorPoint[]>()
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of points) {
    const k = p.source ?? ''; const a = byFile.get(k); if (a) a.push(p); else byFile.set(k, [p])
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y
  }
  const reach = Math.max(maxX - minX, maxY - minY) * FLAG_OFFSET
  const out: ScatterPoint[] = []
  flags.forEach((f, i) => {
    const near = byFile.get(f.file)
    if (!near || near.some((p) => f.chunk_index === null || p.chunk_index === f.chunk_index)) return // the chunk has its own dot (it is indexed, or the flag names the whole file)
    const want = f.chunk_index ?? 0
    const n = near.reduce((best, p) => (Math.abs((p.chunk_index ?? 0) - want) < Math.abs((best.chunk_index ?? 0) - want) ? p : best), near[0])
    const angle = (i * 2.399963) % (2 * Math.PI) // golden angle: stand-ins of one file fan out instead of stacking
    out.push({
      id: FLAG_DOT + flagKey(f), x: n.x + Math.cos(angle) * reach, y: n.y + Math.sin(angle) * reach,
      group: folderOf(f.file), type: typeOf({ source: f.file, type: null }), snippet: f.excerpt ?? '', status: 'flagged',
    })
  })
  return out
}

export interface ScatterModel {
  points: ScatterPoint[]
  groups: ScatterGroup[]
  types: ScatterType[]
  statuses: ScatterStatus[]
  total: number
  shown: number
}

export function toScatter(input: ScatterInput, max = MAX_POINTS): ScatterModel {
  const status = statusesOf(input)
  const all = input.map.points
  const sampled = samplePoints(all, new Set(status.keys()), max)
  const stand = flagDots(all, input.flags ?? [])
  const folders = new Map<string, number>()
  for (const p of stand) { folders.set(p.group, (folders.get(p.group) ?? 0) + 1) }
  for (const p of sampled) { const f = folderOf(p.source); folders.set(f, (folders.get(f) ?? 0) + 1) }
  const order = [...folders.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([f]) => f)
  const groups: ScatterGroup[] = order.map((f, i) => ({ id: f, label: f, tone: 'muted', colour: seriesColor(slotOf(i)) }))
  const typeCount = new Map<string, number>()
  const points: ScatterPoint[] = sampled.map((p) => {
    const type = typeOf(p)
    typeCount.set(type, (typeCount.get(type) ?? 0) + 1)
    const st = status.get(p.id)
    return { id: p.id, x: p.x, y: p.y, group: folderOf(p.source), type, snippet: p.snippet, ...(st ? { status: st } : {}) }
  })
  for (const p of stand) { typeCount.set(p.type!, (typeCount.get(p.type!) ?? 0) + 1); points.push(p) }
  const types: ScatterType[] = [...typeCount.keys()].sort().map((t) => ({ id: t, label: `${t}s` }))
  const flagged = input.flags?.length ?? 0
  const statuses = SCATTER_STATUSES.map((st) => (st.id === 'flagged' ? { ...st, count: flagged } : st))
  return { points, groups, types, statuses, total: all.length, shown: points.length - stand.length }
}
