/** Pure maths of the ScatterMap: view (zoom + pan), dot size, box zoom, cluster centres and label placement. */

export interface View { k: number; tx: number; ty: number }
export const IDENTITY: View = { k: 1, tx: 0, ty: 0 }
export const MIN_ZOOM = 0.7
export const MAX_ZOOM = 60

export const clampZoom = (k: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k))

/** Zoom by `factor` keeping the screen point (cx, cy) fixed. */
export function zoomAt(v: View, cx: number, cy: number, factor: number): View {
  const k = clampZoom(v.k * factor)
  const f = k / v.k
  return { k, tx: cx - (cx - v.tx) * f, ty: cy - (cy - v.ty) * f }
}

export const panBy = (v: View, dx: number, dy: number): View => ({ ...v, tx: v.tx + dx, ty: v.ty + dy })

/** View that fits the screen rectangle (under view `v`) into a w x h box. */
export function boxZoomView(v: View, rect: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number): View {
  const bw = Math.max(4, Math.abs(rect.x1 - rect.x0)), bh = Math.max(4, Math.abs(rect.y1 - rect.y0))
  const k = clampZoom(v.k * Math.min(w / bw, h / bh))
  const cx = (rect.x0 + rect.x1) / 2, cy = (rect.y0 + rect.y1) / 2
  const bx = (cx - v.tx) / v.k, by = (cy - v.ty) / v.k // the rectangle centre in unzoomed pixels
  return { k, tx: w / 2 - bx * k, ty: h / 2 - by * k }
}

/** Dot radius in pixels. Scaled: tiny when zoomed out, growing slowly as you zoom in. Fixed: the old, large dot. */
export function dotRadius(k: number, scaled: boolean): number {
  if (!scaled) return 4.5
  return Math.min(5, Math.max(0.8, 0.8 * Math.pow(k, 0.5)))
}

export interface Centre { id: string; x: number; y: number; count: number }

/** Median position of each group's points (robust against stray points), in the same units as the input. */
export function clusterCentres(points: ReadonlyArray<{ x: number; y: number; group: string }>): Centre[] {
  const by = new Map<string, { xs: number[]; ys: number[] }>()
  for (const p of points) {
    const e = by.get(p.group) ?? { xs: [], ys: [] }
    e.xs.push(p.x); e.ys.push(p.y); by.set(p.group, e)
  }
  const med = (a: number[]) => { const s = [...a].sort((m, n) => m - n); return s[Math.floor(s.length / 2)] }
  return [...by.entries()].map(([id, e]) => ({ id, x: med(e.xs), y: med(e.ys), count: e.xs.length }))
}

export interface LabelBox { id: string; x: number; y: number; w: number; h: number; weight: number }

/** Greedy placement: heaviest first, a label that overlaps a placed one (or sits outside the box) is hidden. */
export function placeLabels(labels: LabelBox[], width: number, height: number): Set<string> {
  const placed: LabelBox[] = []
  for (const l of [...labels].sort((a, b) => b.weight - a.weight)) {
    const x0 = l.x - l.w / 2, x1 = l.x + l.w / 2, y0 = l.y - l.h / 2, y1 = l.y + l.h / 2
    if (x0 < 0 || y0 < 0 || x1 > width || y1 > height) continue
    const clash = placed.some((p) => x0 < p.x + p.w / 2 && x1 > p.x - p.w / 2 && y0 < p.y + p.h / 2 && y1 > p.y - p.h / 2)
    if (!clash) placed.push(l)
  }
  return new Set(placed.map((p) => p.id))
}

export const zoomLabel = (k: number): string => `${k < 10 ? k.toFixed(1) : Math.round(k)}x`

// ---- filtering ----

/** A facet is either "everything" (null) or the set of ids that are on. */
export type Facet = ReadonlySet<string> | null
export interface ScatterFilter { groups: Facet; types: Facet; statuses: Facet; hideHealthy: boolean }
export const NO_FILTER: ScatterFilter = { groups: null, types: null, statuses: null, hideHealthy: false }

/** Click on one id of a facet: from "all" it isolates that id; otherwise it adds or removes it. Nothing left, or everything on, is "all" again. */
export function toggleFacet(cur: Facet, id: string, all: readonly string[]): Facet {
  if (all.length <= 1) return null
  if (cur === null) return new Set([id])
  const next = new Set(cur)
  if (next.has(id)) next.delete(id); else next.add(id)
  return next.size === 0 || next.size >= all.length ? null : next
}

/** Click on one status chip: an independent on / off switch for that status only. `null` = every chip on; the set may become empty (all off). */
export function toggleSwitch(cur: Facet, id: string, all: readonly string[]): Facet {
  const next = new Set(cur ?? all)
  if (next.has(id)) next.delete(id); else next.add(id)
  return next.size >= all.length ? null : next
}

export const POINT_HIDDEN = 0
export const POINT_DIM = 1
export const POINT_SHOWN = 2

export interface FilterablePoint { group: string; type?: string; status?: string }

/** Per point: hidden (healthy while "hide healthy" is on, or a status chip switched off), dimmed (outside the selected type / category) or shown.
 *  `unhealthy` lists the status ids that are not healthy; any other status (or none) counts as healthy. */
export function pointStates(points: ReadonlyArray<FilterablePoint>, f: ScatterFilter, unhealthy: ReadonlySet<string>): Uint8Array {
  const out = new Uint8Array(points.length)
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    const bad = p.status !== undefined && unhealthy.has(p.status)
    if (f.hideHealthy && !bad) { out[i] = POINT_HIDDEN; continue }
    if (bad && f.statuses !== null && !f.statuses.has(p.status as string)) { out[i] = POINT_HIDDEN; continue }  // a status switched off hides only its own dots
    const ok = (f.groups === null || f.groups.has(p.group)) && (f.types === null || (p.type !== undefined && f.types.has(p.type)))
    out[i] = ok ? POINT_SHOWN : POINT_DIM
  }
  return out
}

/** Why nothing is visible, or null when something is. `states` comes from `pointStates`; dimmed points count as hidden here (they are only a faint trace). */
export function emptyReason(points: ReadonlyArray<FilterablePoint>, f: ScatterFilter, unhealthy: ReadonlySet<string>, states: Uint8Array): string | null {
  if (points.length === 0 || states.some((s) => s === POINT_SHOWN)) return null
  const allOff = f.statuses !== null && f.statuses.size === 0
  const anyHealthy = points.some((p) => p.status === undefined || !unhealthy.has(p.status))
  if (allOff && f.hideHealthy) return 'Nothing to show: all statuses are switched off and healthy chunks are hidden'
  if (allOff && !anyHealthy) return 'Nothing to show: all statuses are switched off'
  if (f.hideHealthy) return 'Nothing to show: healthy chunks are hidden and no other chunk matches'
  return 'Nothing to show: no chunk matches the selected type, category and status'
}

/** How many points carry each value of a field (type, group or status), in order of first appearance. */
export function countBy(points: ReadonlyArray<FilterablePoint>, key: 'group' | 'type' | 'status'): Map<string, number> {
  const m = new Map<string, number>()
  for (const p of points) { const v = p[key]; if (v !== undefined) m.set(v, (m.get(v) ?? 0) + 1) }
  return m
}

// ---- focus and fresh dots ----

/** View that puts the unzoomed pixel (bx, by) in the middle of a w x h box at zoom `k` (a `?focus=` link, a list click). */
export function centeredView(bx: number, by: number, w: number, h: number, k = 3): View {
  const z = clampZoom(k)
  return { k: z, tx: w / 2 - bx * z, ty: h / 2 - by * z }
}

/** One pulse of the ring around freshly added dots: opacity 1 -> FRESH_LOW -> 1 (the look the old SVG map had: 1.4 s, ease-in-out, endless). */
export const FRESH_PERIOD_MS = 1400
export const FRESH_LOW = 0.45
/** Ring opacity `ms` after the animation started. `reduced` (prefers-reduced-motion) gives a still, full ring. */
export function freshPulse(ms: number, reduced = false): number {
  if (reduced) return 1
  const phase = (((ms % FRESH_PERIOD_MS) + FRESH_PERIOD_MS) % FRESH_PERIOD_MS) / FRESH_PERIOD_MS
  const s = phase < 0.5 ? phase * 2 : (1 - phase) * 2 // 0 -> 1 -> 0 over one period
  const eased = s * s * (3 - 2 * s) // smooth start and end, like CSS ease-in-out
  return 1 - (1 - FRESH_LOW) * eased
}
/** Ring opacity rounded to 2 decimals, so the canvas redraws only when the ring visibly changes. */
export const freshPulseStep = (ms: number, reduced = false): number => Math.round(freshPulse(ms, reduced) * 50) / 50
/** Time between two redraws of the pulse (about 20 per second is smooth enough for a 1.4 s pulse). */
export const FRESH_FRAME_MS = 50
