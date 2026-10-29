import type { CSSProperties, ReactNode } from 'react'
import { SlideText } from '../data/SlideText'

export interface LegendItem {
  id: string
  label: ReactNode
  /** muted second line (model, judge...) */
  sub?: ReactNode
  /** inline style that sets --series (use seriesStyle(i)) */
  style: CSSProperties
  /** right-hand value (score) */
  value?: ReactNode
  /** hover text */
  title?: string
}

export interface ChartLegendProps {
  label: string
  items: LegendItem[]
  /** ids that are hidden; the chart keeps its data, only the drawing changes */
  hidden: Set<string>
  onToggle: (id: string) => void
  onAll: () => void
  onNone: () => void
  onHover?: (id: string | null) => void
  /** rows without the sub line (many items) */
  dense?: boolean
  /** fixed height of the scrolling list, so the legend lines up with its chart */
  height?: number | string
}

/** Legend that doubles as the show/hide control: a checkbox, the series colour and a name per row, "n of N shown" with All / None.
 *  The list scrolls inside its own box, so any number of items fits. */
export function ChartLegend({ label, items, hidden, onToggle, onAll, onNone, onHover, dense, height }: ChartLegendProps) {
  const shown = items.filter((it) => !hidden.has(it.id)).length
  return (
    <div className={`chart-legend${dense ? ' chart-legend--dense' : ''}`} role="group" aria-label={label}>
      <div className="chart-legend__bulk">
        <span>{shown} of {items.length} shown</span>
        <button type="button" className="dc-link" onClick={onAll}>All</button>
        <button type="button" className="dc-link" onClick={onNone}>None</button>
      </div>
      <ul className="chart-legend__list" style={height !== undefined ? { maxHeight: height } : undefined}>
        {items.map((it) => (
          <li key={it.id}>
            <label className={`chart-legend__row ds-slide-host${hidden.has(it.id) ? ' is-off' : ''}`} title={it.title} onPointerEnter={() => onHover?.(it.id)} onPointerLeave={() => onHover?.(null)}>
              <input type="checkbox" checked={!hidden.has(it.id)} onChange={() => onToggle(it.id)} aria-label={`Show ${typeof it.label === 'string' ? it.label : it.id}`} />
              <span className="chart__swatch chart__swatch--series" style={it.style} />
              <span className="chart-legend__text"><b><SlideText>{it.label}</SlideText></b>{it.sub && <span><SlideText>{it.sub}</SlideText></span>}</span>
              {it.value !== undefined && <strong className="chart-legend__value">{it.value}</strong>}
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
