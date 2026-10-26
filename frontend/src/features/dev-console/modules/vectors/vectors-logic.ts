import type { VectorMap, VectorPoint } from '../../../../api/dev-real'

export type ColourBy = 'source' | 'team' | 'type' | 'status'
export const COLOUR_KEYS: ColourBy[] = ['source', 'team', 'type', 'status']
export const STALE_DAYS = 7
export const MAX_TONES = 6
export const NONE_LABEL = '(none)'
export const OTHER_LABEL = 'other'
export type PointTone = 1 | 2 | 3 | 4 | 5 | 6 | 'muted'

export interface View { k: number; tx: number; ty: number }
export interface Box { w: number; h: number; pad: number }
export const IDENTITY: View = { k: 1, tx: 0, ty: 0 }
export const MIN_ZOOM = 0.6
export const MAX_ZOOM = 40

/** Base layout: model coordinates (-1..1, y up) to pixels inside the box, y flipped. */
export function baseXY(x: number, y: number, box: Box): [number, number] {
  const iw = Math.max(1, box.w - 2 * box.pad)
  const ih = Math.max(1, box.h - 2 * box.pad)
  return [box.pad + ((x + 1) / 2) * iw, box.pad + ((1 - y) / 2) * ih]
}

/** Pixels of a model point after zoom and pan. */
export function toScreen(x: number, y: number, box: Box, v: View): [number, number] {
  const [bx, by] = baseXY(x, y, box)
  return [bx * v.k + v.tx, by * v.k + v.ty]
}

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k))
}

/** Zoom by `factor` keeping the point under (cx, cy) fixed. */
export function zoomAt(v: View, cx: number, cy: number, factor: number): View {
  const k = clampZoom(v.k * factor)
  const f = k / v.k
  return { k, tx: cx - (cx - v.tx) * f, ty: cy - (cy - v.ty) * f }
}

export function panBy(v: View, dx: number, dy: number): View {
  return { ...v, tx: v.tx + dx, ty: v.ty + dy }
}

/** View that puts a model point in the middle of the box at the given zoom. */
export function centerOn(x: number, y: number, box: Box, k: number): View {
  const [bx, by] = baseXY(x, y, box)
  return { k, tx: box.w / 2 - bx * k, ty: box.h / 2 - by * k }
}

export function valueOf(p: VectorPoint, key: ColourBy): string {
  return p[key] || NONE_LABEL
}

export interface Group { label: string; count: number; tone: PointTone }

/** Groups by one metadata field: biggest first, the top six get chart tones, the rest share one muted "other". */
export function groupPoints(points: VectorPoint[], key: ColourBy): { groups: Group[]; toneOf: Map<string, PointTone>; labelOf: Map<string, string> } {
  const counts = new Map<string, number>()
  for (const p of points) counts.set(valueOf(p, key), (counts.get(valueOf(p, key)) ?? 0) + 1)
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const split = sorted.length > MAX_TONES ? MAX_TONES - 1 : sorted.length // keep a slot for "other" only when needed
  const groups: Group[] = sorted.slice(0, split).map(([label, count], i) => ({ label, count, tone: (i + 1) as PointTone }))
  const rest = sorted.slice(split)
  if (rest.length) groups.push({ label: OTHER_LABEL, count: rest.reduce((n, [, c]) => n + c, 0), tone: 'muted' })
  const byLabel = new Map(groups.map((g) => [g.label, g]))
  const toneOf = new Map<string, PointTone>()
  const labelOf = new Map<string, string>()
  for (const p of points) {
    const raw = valueOf(p, key)
    const g = byLabel.get(raw) ?? byLabel.get(OTHER_LABEL)!
    toneOf.set(p.id, g.tone)
    labelOf.set(p.id, g.label === OTHER_LABEL ? raw : g.label)
  }
  return { groups, toneOf, labelOf }
}

export function isStale(indexedAt: string | null, now: number, days = STALE_DAYS): boolean {
  if (!indexedAt) return false
  const t = Date.parse(indexedAt)
  return Number.isFinite(t) && now - t > days * 86_400_000
}

export function duplicateIds(map: VectorMap): Set<string> {
  const s = new Set<string>()
  for (const d of map.duplicates) { s.add(d.a); s.add(d.b) }
  return s
}

export interface MapSummary { chunks: number; sources: number; duplicatePairs: number; duplicateChunks: number; stalePct: number; explainedPct: number }

export function summarize(map: VectorMap, now: number): MapSummary {
  const n = map.points.length
  const stale = map.points.filter((p) => isStale(p.indexed_at, now)).length
  return {
    chunks: n,
    sources: new Set(map.points.map((p) => p.source).filter(Boolean)).size,
    duplicatePairs: map.duplicates.length,
    duplicateChunks: duplicateIds(map).size,
    stalePct: n ? Math.round((stale / n) * 100) : 0,
    explainedPct: Math.round(map.explained * 100),
  }
}

export function explainedNote(pct: number): string {
  return `The two axes explain ${pct}% of the variance. Distances on this map are a rough picture, so do not read exact closeness from them; the scores are the real measure.`
}

/** Focus id from the URL; null when it is not a chunk on the map. */
export function focusId(raw: string | null, points: VectorPoint[]): string | null {
  return raw && points.some((p) => p.id === raw) ? raw : null
}

export function pointLabel(p: VectorPoint): string {
  return p.source ?? p.id
}
