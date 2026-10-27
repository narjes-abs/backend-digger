import type { CSSProperties, ReactNode } from 'react'

export interface HoverCardRow {
  id: string
  /** inline style that sets --series (use seriesStyle(i)) */
  style: CSSProperties
  value: ReactNode
  /** small tag, e.g. "best" */
  tag?: ReactNode
  /** muted text right of the value, e.g. "-7 pts" */
  note?: ReactNode
  /** text before the value (leave out when the legend already names the series) */
  label?: ReactNode
}

export interface HoverCardProps {
  title: ReactNode
  rows: HoverCardRow[]
  footer?: ReactNode
  /** position inside the chart box (position: relative) */
  left: number
  top: number
  width: number
}

/** One transparent hover card for a chart column: a colour cube and the value per series, with an optional tag and note. */
export function HoverCard({ title, rows, footer, left, top, width }: HoverCardProps) {
  return (
    <div className="chart__card" aria-live="polite" style={{ left, top, width }}>
      <div className="chart__tip-title">{title}</div>
      {rows.map((r) => (
        <div key={r.id} className="chart__tip-row">
          <span className="chart__swatch chart__swatch--series" style={r.style} />
          {r.label !== undefined && <span className="chart__card-label">{r.label}</span>}
          {r.tag}
          <strong>{r.value}</strong>
          <span className="chart__card-note">{r.note}</span>
        </div>
      ))}
      {footer && <div className="chart__card-foot">{footer}</div>}
    </div>
  )
}
