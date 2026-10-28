import type { IngestEvent } from '../../../../../api/dev-types'

/** Smallest gap between two map requests while a run is going. */
export const MAP_REFETCH_MS = 2000
/** How long newly added nodes keep their ring. */
export const NEW_RING_MS = 6000

/** Ids in `next` that were not in `prev`. With no previous map nothing is new (the first load is not an addition). */
export function newIds(prev: ReadonlyArray<{ id: string }> | null | undefined, next: ReadonlyArray<{ id: string }>): string[] {
  if (!prev) return []
  const seen = new Set(prev.map((p) => p.id))
  return next.filter((p) => !seen.has(p.id)).map((p) => p.id)
}

/** True for run events after which the chunk count can have changed: vectors written or saved, or the run is done. */
export function changesChunks(ev: IngestEvent): boolean {
  if (ev.type === 'ingest_done') return true
  if (ev.type !== 'ingest_progress') return false
  return (ev.data.stage === 'writing_vectors' || ev.data.stage === 'saving') && ev.data.status !== 'waiting'
}

/** Throttle: a refetch is due when none ran yet or the last one is at least `gap` ms old. */
export function refetchDue(lastAt: number | null, now: number, gap = MAP_REFETCH_MS): boolean {
  return lastAt === null || now - lastAt >= gap
}

/** The one-line status under the map caption. */
export function liveStatus(running: boolean, newChunks: number, total: number): string {
  return running ? `Ingesting: ${newChunks} new chunk${newChunks === 1 ? '' : 's'} so far` : `Up to date: ${total} chunk${total === 1 ? '' : 's'}`
}
