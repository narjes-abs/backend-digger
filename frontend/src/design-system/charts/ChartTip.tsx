import type { TipState } from './chart-utils'
import { toneVar } from './chart-utils'

/** Hover tooltip, positioned inside the chart box (the box is position: relative). */
export function ChartTip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null
  const left = Math.min(Math.max(tip.x, 70), Math.max(70, width - 70))
  return (
    <div className="chart__tip" role="presentation" style={{ left, top: tip.y }}>
      <div className="chart__tip-title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div key={r.label} className="chart__tip-row">
          {r.tone !== undefined && <span className="chart__swatch" style={{ background: toneVar(r.tone) }} />}
          <span>{r.label}</span>
          <strong>{r.value}</strong>
        </div>
      ))}
    </div>
  )
}

export function Legend({ items }: { items: Array<{ label: string; tone: import('./chart-utils').Tone }> }) {
  return (
    <ul className="chart__legend">
      {items.map((it) => (
        <li key={it.label}>
          <span className="chart__swatch" style={{ background: toneVar(it.tone) }} />
          {it.label}
        </li>
      ))}
    </ul>
  )
}
