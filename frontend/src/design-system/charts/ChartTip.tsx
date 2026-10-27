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

export interface KeyItem {
  label: string
  tone?: import('./chart-utils').Tone
  /** faint count after the label */
  count?: number
  /** swatch without a colour tone: greyed square or an open ring */
  swatch?: 'faint' | 'ring'
}

export function Legend({ items, label, className = '' }: { items: KeyItem[]; label?: string; className?: string }) {
  return (
    <ul className={`chart__legend ${className}`.trim()} aria-label={label}>
      {items.map((it) => (
        <li key={it.label}>
          <span className={it.swatch ? `chart__swatch chart__swatch--${it.swatch}` : 'chart__swatch'} style={it.tone ? { background: toneVar(it.tone) } : undefined} />
          {it.label}
          {it.count !== undefined && <> <span className="dc-faint">{it.count}</span></>}
        </li>
      ))}
    </ul>
  )
}
