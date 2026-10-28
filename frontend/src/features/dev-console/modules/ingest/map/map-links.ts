import type { VectorMap } from '../../../../../api/dev-real'

/** Pairs at or above this cosine are near-duplicates (same rule as the backend). */
export const DUP_COSINE = 0.97
export type ConnectionsMode = 'off' | 'selected' | 'all'
export interface Link { a: string; b: string; cosine: number }
export interface LinkStyle { opacity: number; width: number }

export const isDuplicate = (cosine: number): boolean => cosine >= DUP_COSINE
const key = (l: Link) => (l.a < l.b ? `${l.a}|${l.b}` : `${l.b}|${l.a}`)

/** Nearest-neighbour links and duplicate pairs as one list without repeated pairs (a missing `neighbours` list counts as empty). */
export function allLinks(map: Pick<VectorMap, 'duplicates' | 'neighbours'>): Link[] {
  const seen = new Map<string, Link>()
  for (const l of [...(map.neighbours ?? []), ...map.duplicates]) if (!seen.has(key(l))) seen.set(key(l), l)
  return [...seen.values()]
}

/** Number of links per chunk id. */
export function degreeMap(links: readonly Link[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const l of links) { m.set(l.a, (m.get(l.a) ?? 0) + 1); m.set(l.b, (m.get(l.b) ?? 0) + 1) }
  return m
}

/** Links that touch one chunk, strongest first. */
export function linksFor(links: readonly Link[], id: string | null): Link[] {
  if (!id) return []
  return links.filter((l) => l.a === id || l.b === id).sort((x, y) => y.cosine - x.cosine)
}

/** The other end of a link. */
export const otherEnd = (l: Link, id: string): string => (l.a === id ? l.b : l.a)

/** Which links to draw: Off none, Selected the links of the selected chunk, All every link. */
export function visibleLinks(links: readonly Link[], mode: ConnectionsMode, selected: string | null): Link[] {
  if (mode === 'all') return [...links]
  if (mode === 'selected') return linksFor(links, selected)
  return []
}

/** Strength 0..1 from a cosine: 0.4 and lower is 0, 1 is 1. */
export const strength = (cosine: number): number => Math.min(1, Math.max(0, (cosine - 0.4) / 0.6))

/** Line opacity and width from the cosine; `faint` (mode All) keeps every line light. */
export function linkStyle(cosine: number, faint = false): LinkStyle {
  const s = strength(cosine)
  return faint ? { opacity: 0.08 + 0.22 * s, width: 0.8 } : { opacity: 0.25 + 0.7 * s, width: 0.8 + 1.8 * s }
}

/** Dot radius: base plus a small step per link, capped. */
export function nodeRadius(base: number, degree: number, step = 0.5, cap = 4): number {
  return base + Math.min(cap, degree * step)
}
