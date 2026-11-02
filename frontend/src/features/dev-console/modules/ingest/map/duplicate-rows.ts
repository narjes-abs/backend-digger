import type { ChunkDup } from './chunk-dups'
import type { DupDoc } from './duplicate-rule'

/**
 * The one place that says how many duplicates there are. The Duplicates list (heading, Docs / Chunks / All switch, rows),
 * the "Apply suggested" button and the overview tile all read it, so they cannot drift apart.
 *
 * Unit: one row = one thing the owner can clean up with one action: a whole duplicate document (remove or merge it)
 * or one extra chunk copy (remove or merge it into the copy that stays).
 */
export interface DuplicateRows {
  docs: DupDoc[]
  chunks: ChunkDup[]
  /** docs + chunks: the "All" count, the list heading and the tile */
  total: number
}

const NO_IDS: ReadonlySet<string> = new Set()

/** The rows still on offer: rows the duplicates job has already removed (a document or chunk on either side) are gone at once, before the map reloads. */
export function visibleDuplicates(docs: readonly DupDoc[], chunks: readonly ChunkDup[], removedDocIds: ReadonlySet<string> = NO_IDS, removedChunkIds: ReadonlySet<string> = NO_IDS): DuplicateRows {
  const d = removedDocIds.size ? docs.filter((x) => !removedDocIds.has(x.docId) && !removedDocIds.has(x.ofId)) : [...docs]
  const c = removedChunkIds.size ? chunks.filter((x) => !removedChunkIds.has(x.dropId) && !removedChunkIds.has(x.keepId)) : [...chunks]
  return { docs: d, chunks: c, total: d.length + c.length }
}
