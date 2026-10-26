import type { Leaf } from './leaves'
import type { ResultData } from '../../../api/types'

export const MAX_EVIDENCE = 8
export const CARD_MIN = 200
export const CARD_CAP = 280

// rough text widths (px per character) used to size boxes before the browser lays them out
const leafWidth = (leaf: Leaf) => 28 + 10 + 24 + 22 + 24 + leaf.label.length * 6.6
const itemWidth = (r: ResultData) => {
  const e = r.evidence[0]
  const src = e ? `${e.source.split(/[\\/]/).pop() ?? ''} \u00b7 ${e.location}`.length : 12
  return 30 + Math.max(`${r.method} ${r.path}`.length * 7.6, src * 6.2)
}

export interface Pt { x: number; y: number }
export interface Box extends Pt { w: number; h: number }

export interface Layout {
  brain: Pt & { r: number }
  leaves: Array<{ leaf: Leaf; box: Box }>
  evidence: Array<{ result: ResultData; box: Box }>
  more: Box | null
  moreCount: number
}

/** Results shown on the arc for the selected leaf; a suggested leaf shows the `near` results. */
export function evidenceFor(leaf: Leaf | undefined, all: Leaf[]): ResultData[] {
  if (!leaf) return []
  if (leaf.group !== 'suggested') return leaf.results
  const byId = new Map(all.flatMap((l) => l.results).map((r) => [r.id, r]))
  const seen = new Set<string>()
  const out: ResultData[] = []
  for (const s of leaf.results) {
    for (const id of s.suggestion?.near ?? []) {
      const r = byId.get(id)
      if (r && !seen.has(id)) {
        seen.add(id)
        out.push(r)
      }
    }
  }
  return out
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function computeLayout(w: number, h: number, leaves: Leaf[], selected: Leaf | undefined, evidence: ResultData[]): Layout {
  const pad = 12
  const r = clamp(Math.min(w, h) * 0.085, 26, 50)
  // no results yet: the brain waits in the middle of the empty area
  const brain = leaves.length ? { x: pad + r + 14, y: h / 2, r } : { x: w / 2, y: h / 2, r }

  const cardH = 58
  const itemH = 68

  const colLeft = brain.x + r + clamp(w * 0.07, 28, 90)
  const n = leaves.length
  const step = n > 1 ? Math.min(cardH + 22, (h - 2 * pad - cardH) / (n - 1)) : 0
  const bulge = clamp(w * 0.04, 10, 40)
  // Room left for the card column: keep at least a 150 px evidence item to its right.
  const cardCap = Math.max(150, Math.min(CARD_CAP, w - colLeft - bulge - pad - 150 - 24))
  const cardMin = Math.min(CARD_MIN, cardCap)
  const leafBoxes = leaves.map((leaf, i) => {
    const dy = (i - (n - 1) / 2) * step
    const half = Math.max(1, ((n - 1) / 2) * step)
    const x = colLeft + bulge * (1 - (dy / half) ** 2)
    const cardW = clamp(leafWidth(leaf), cardMin, cardCap)
    return { leaf, box: { x, y: h / 2 + dy - cardH / 2, w: cardW, h: cardH } }
  })

  const shown = evidence.slice(0, MAX_EVIDENCE)
  const moreCount = evidence.length - shown.length
  const slots = shown.length + (moreCount > 0 ? 1 : 0)
  const maxCardW = leafBoxes.reduce((m, x) => Math.max(m, x.box.w), 0)
  const leafRightMax = colLeft + bulge + maxCardW
  const itemCap = Math.max(130, Math.min(CARD_CAP, w - pad - leafRightMax - 24))
  const itemW = clamp(shown.reduce((m, r) => Math.max(m, itemWidth(r)), 0), Math.min(160, itemCap), itemCap)
  const arcMaxX = w - itemW - pad
  const evBoxes: Layout['evidence'] = []
  let more: Box | null = null
  if (slots > 0 && selected) {
    const estep = slots > 1 ? Math.min(itemH + 12, (h - 2 * pad - itemH) / (slots - 1)) : 0
    const leafRight = leafRightMax
    const room = Math.max(0, arcMaxX - (leafRight + 24))
    const sag = Math.min(room, 56)
    const half = Math.max(1, ((slots - 1) / 2) * estep)
    const place = (i: number): Box => {
      const dy = (i - (slots - 1) / 2) * estep
      return { x: arcMaxX - sag * (dy / half) ** 2, y: h / 2 + dy - itemH / 2, w: itemW, h: itemH }
    }
    shown.forEach((result, i) => evBoxes.push({ result, box: place(i) }))
    if (moreCount > 0) more = place(slots - 1)
  }
  return { brain, leaves: leafBoxes, evidence: evBoxes, more, moreCount }
}

/** Cubic bezier from a to b, horizontal tangents. */
export function curve(a: Pt, b: Pt): string {
  const dx = Math.max(24, (b.x - a.x) * 0.5)
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`
}
