/** Pure logic of the Sources map demo: join the source list with the map points, selection, highlight, question hits. */
import type { VectorPoint } from '../../../api/dev-real'
import type { SearchReport } from '../../../api/dev-real'
import type { LiveSource } from '../modules/ingest/ingest-logic'
import { groupPoints } from '../modules/vectors/vectors-logic'
import type { PointTone } from '../modules/vectors/vectors-logic'

export type DemoId = 'a' | 'b' | 'c'
export const DEMOS: Array<{ id: DemoId; label: string; hint: string }> = [
  { id: 'a', label: 'A · Side by side', hint: 'Source list next to the map' },
  { id: 'b', label: 'B · Map first', hint: 'Big map, sources as chips below' },
  { id: 'c', label: 'C · One map per source', hint: 'Small maps, one card per source' },
]
export function parseDemo(raw: string | null): DemoId {
  return raw === 'b' || raw === 'c' ? raw : 'a'
}

export interface SourceRow {
  id: string
  name: string
  status: LiveSource['status']
  chunks: number
  tone: PointTone
  documents: number
  failed: number
  lastIndexed: string | null
}

/** One row per listed source, coloured like its points on the map (matched by source name). */
export function sourceRows(sources: LiveSource[], points: VectorPoint[]): SourceRow[] {
  const { groups } = groupPoints(points, 'source')
  const toneByName = new Map(groups.map((g) => [g.label, g.tone]))
  return sources.map((s) => ({
    id: s.id, name: s.name, status: s.status, chunks: s.chunks, tone: toneByName.get(s.name) ?? 'muted',
    documents: s.documents, failed: s.failed, lastIndexed: s.last_indexed,
  }))
}

/** Chunks whose source is not in the list (an unlisted or removed source). */
export function unlistedCount(sources: LiveSource[], points: VectorPoint[]): number {
  const names = new Set(sources.map((s) => s.name))
  return points.filter((p) => !p.source || !names.has(p.source)).length
}

export function pointIdsOf(points: VectorPoint[], sourceNames: ReadonlySet<string>): Set<string> {
  return new Set(points.filter((p) => p.source !== null && sourceNames.has(p.source)).map((p) => p.id))
}

/** Select or deselect one source; several can be on at once. */
export function toggleId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected)
  if (next.has(id)) next.delete(id); else next.add(id)
  return next
}

export const sourceOfPoint = (points: VectorPoint[], pointId: string): string | null => points.find((p) => p.id === pointId)?.source ?? null

/**
 * Which points to light up: the hovered source wins, then the selected sources, then the hits of a question.
 * null = nothing to emphasise (all points drawn normally).
 */
export function highlightIds(args: { points: VectorPoint[]; rows: SourceRow[]; hover: string | null; selected: ReadonlySet<string>; hitIds: ReadonlySet<string> }): Set<string> | null {
  const { points, rows, hover, selected, hitIds } = args
  const namesOf = (ids: ReadonlySet<string>) => new Set(rows.filter((r) => ids.has(r.id)).map((r) => r.name))
  if (hover) return pointIdsOf(points, namesOf(new Set([hover])))
  if (selected.size > 0) return pointIdsOf(points, namesOf(selected))
  if (hitIds.size > 0) return new Set(hitIds)
  return null
}

export interface HitRow { id: string; rank: number; score: number; source: string }

export function hitRowsOf(report: SearchReport, mode: string): HitRow[] {
  return (report.hits[mode] ?? []).map((h) => ({ id: h.id, rank: h.rank, score: h.score, source: h.source || h.id }))
}

/** The source row a hit belongs to (for selecting it from the hit list). */
export const rowOfSource = (rows: SourceRow[], name: string): SourceRow | undefined => rows.find((r) => r.name === name)

export function formatChunks(n: number): string {
  return `${n} ${n === 1 ? 'chunk' : 'chunks'}`
}
