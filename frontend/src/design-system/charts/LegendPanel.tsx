import './charts.css'
import './metric-chart.css'
import type { CSSProperties, ReactNode } from 'react'
import { ChartLegend } from './ChartLegend'
import type { ChartLegendProps } from './ChartLegend'

/** A chart (or grid of charts) next to its `LegendPanel`; stacks when narrow. Give the chart `className="chart-board__chart"`. */
export function ChartBoard({ children }: { children: ReactNode }) {
  return <div className="chart-board">{children}</div>
}

export interface PanelMode { id: string; label: string }
export interface LegendPanelProps extends Pick<ChartLegendProps, 'items' | 'hidden' | 'onToggle' | 'onAll' | 'onNone' | 'dense'> {
  /** accessible name of the panel */
  label: string
  /** accessible name of the legend inside it */
  legendLabel: string
  /** switch at the top (e.g. win type); leave out for none */
  modes?: PanelMode[]
  modesLabel?: string
  mode?: string
  onMode?: (id: string) => void
  /** one summary sentence under the switch */
  note?: ReactNode
  onHot?: (id: string | null) => void
  height?: number | string
  /** stretch to the neighbouring charts: framed panel, rows share the free height */
  fill?: boolean
  /** extra rows pinned under the list; use `LegendKeys` */
  children?: ReactNode
}

/** The panel beside a chart: optional mode switch, one summary line, the show/hide legend (checkbox, colour, name, value per series). */
export function LegendPanel({ label, legendLabel, modes, modesLabel = 'Mode', mode, onMode, note, items, hidden, onToggle, onAll, onNone, onHot, dense, height, fill, children }: LegendPanelProps) {
  const style: CSSProperties = { height }
  return (
    <aside className={`chart-panel${fill ? ' chart-panel--fill' : ''}`} style={style} aria-label={label}>
      {modes && (
        <div className="dc-seg" role="group" aria-label={modesLabel}>
          {modes.map((m) => <button key={m.id} type="button" className="dc-seg__btn" aria-pressed={mode === m.id} onClick={() => onMode?.(m.id)}>{m.label}</button>)}
        </div>
      )}
      {note !== undefined && <p className="chart-panel__why" role="status">{note}</p>}
      <ChartLegend label={legendLabel} items={items} hidden={hidden} onToggle={onToggle} onAll={onAll} onNone={onNone} onHover={onHot} dense={dense} />
      {children}
    </aside>
  )
}

/** Key rows under a `LegendPanel` list: the minimum line (a checkbox when `onToggleMin` is set), the best-point ring, the winner's glowing line. */
export function LegendKeys({ showMin = true, onToggleMin, minLabel = 'minimum acceptable', bestLabel = 'best for this metric', winnerLabel = 'winner (glowing line)' }: { showMin?: boolean; onToggleMin?: () => void; minLabel?: string; bestLabel?: string; winnerLabel?: string }) {
  return (
    <ul className="chart-panel__keys">
      <li>
        <label className={`chart-legend__row${showMin ? '' : ' is-off'}`}><input type="checkbox" checked={showMin} onChange={onToggleMin} aria-label="Show minimum acceptable line" /><svg width="22" height="10" aria-hidden="true"><line className="chart__min" x1="1" x2="21" y1="5" y2="5" /></svg>{minLabel}</label>
      </li>
      <li className="chart__key"><svg width="22" height="16" aria-hidden="true"><circle className="chart__best-glow" cx="11" cy="8" r="7" /><circle className="chart__best-ring" cx="11" cy="8" r="4.5" fill="none" strokeWidth="2" /></svg>{bestLabel}</li>
      <li className="chart__key"><svg width="22" height="10" aria-hidden="true"><line className="chart__halo chart__halo--key" x1="1" x2="21" y1="5" y2="5" strokeWidth="9" strokeLinecap="round" /><line className="chart__key-line" x1="1" x2="21" y1="5" y2="5" strokeWidth="3" strokeLinecap="round" /></svg>{winnerLabel}</li>
    </ul>
  )
}
