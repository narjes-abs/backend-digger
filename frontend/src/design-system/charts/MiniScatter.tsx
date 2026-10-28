import './mini-scatter.css'
import { toneVar } from './chart-utils'
import type { Tone } from './chart-utils'

export interface MiniScatterPoint { id: string; x: number; y: number }

export interface MiniScatterProps {
  /** every point of the map; coordinates -1..1, y up */
  points: MiniScatterPoint[]
  /** ids drawn in colour; the rest are faint context */
  highlight: ReadonlySet<string>
  tone: Tone
  label: string
}

/** Tiny dot map without axes or interaction: shows where a subset sits among all points (small multiples). */
export function MiniScatter({ points, highlight, tone, label }: MiniScatterProps) {
  const at = (p: MiniScatterPoint) => ({ cx: 4 + ((p.x + 1) / 2) * 92, cy: 4 + ((1 - p.y) / 2) * 92 })
  const on = points.filter((p) => highlight.has(p.id))
  return (
    <svg className="ds-miniscatter" viewBox="0 0 100 100" role="img" aria-label={label}>
      {points.filter((p) => !highlight.has(p.id)).map((p) => <circle key={p.id} {...at(p)} r="1.3" className="ds-miniscatter__off" />)}
      {on.map((p) => <circle key={p.id} {...at(p)} r="1.9" style={{ fill: toneVar(tone) }} />)}
    </svg>
  )
}
