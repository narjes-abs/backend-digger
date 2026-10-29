import './charts.css'
import './metric-chart.css'
import type { CSSProperties, ReactNode } from 'react'
import { MultiLineChart } from './MultiLineChart'
import { MIN_RADAR_AXES, Radar } from './Radar'

export type MetricChartKind = 'table' | 'line' | 'radar'
/** Fewest metrics that get a line chart; under it a table. */
export const LINE_MIN_AXES = 2
/** The chart for a metric count: under 2 a table (a chart of one metric says nothing), 2 a line chart, 3 or more a radar. */
export const metricChartKind = (n: number): MetricChartKind => (n < LINE_MIN_AXES ? 'table' : n < MIN_RADAR_AXES ? 'line' : 'radar')

export interface MetricAxis {
  key: string
  label: string
  /** minimum acceptable (0-1), drawn as the yellow dashed line */
  min?: number | null
  /** id of the series that is best on this axis (ring and glow; bold in the table) */
  best?: string | null
  /** lower is better: shown as the raw number in the table, never highlighted */
  lower?: boolean
}
export interface MetricSeries {
  id: string
  label: string
  /** sets --series (use seriesStyle(i)); the index decides the colour, so keep it the same across charts */
  style: CSSProperties
  /** one value per axis, null = not measured */
  values: (number | null | undefined)[]
  /** the series' summary number (chips under the chart, order of the card) */
  total?: number | null
}

const asPct = (v: number | null | undefined): string => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '–')
const FALLBACK_MIN = 0.6
const spread = (series: MetricSeries[], k: number) => {
  const v = series.map((s) => s.values[k]).filter((x): x is number => typeof x === 'number')
  return v.length ? Math.round((Math.max(...v) - Math.min(...v)) * 100) : 0
}

export interface ValuesTableProps {
  axes: MetricAxis[]
  series: Array<Pick<MetricSeries, 'id' | 'label' | 'values'>>
  caption?: string
  /** header of the first column (the series' name) */
  rowLabel?: string
  /** bold the best value per column (default true; never with a single row) */
  highlight?: boolean
  format?: (v: number | null | undefined) => string
}
/** Compact table of each series' own values per axis, the best value per column highlighted. */
export function ValuesTable({ axes, series, caption, rowLabel = 'Name', highlight = true, format = asPct }: ValuesTableProps) {
  const best = axes.map((a, k) => (a.lower ? Infinity : Math.max(...series.map((s) => s.values[k]).filter((v): v is number => typeof v === 'number'))))
  return (
    <div className="dc-table-wrap">
      <table className="dc-table chart-values">
        {caption && <caption>{caption}</caption>}
        <thead><tr><th scope="col">{rowLabel}</th>{axes.map((a) => <th key={a.key} scope="col" className="chart-values__num">{a.label}</th>)}</tr></thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.id}>
              <th scope="row">{s.label}</th>
              {axes.map((a, k) => { const v = s.values[k]; return <td key={a.key} className={`chart-values__num${typeof v === 'number' && v === best[k] && highlight && series.length > 1 ? ' chart-values__best' : ''}`}>{typeof v === 'number' ? (a.lower ? v : format(v)) : '–'}</td> })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** One metric across the series: ranked best first, colour chip and trophy like the other boxes, the gap to the best in points, hidden series dimmed. */
function RankedValues({ axis, series, winner, hidden, hot, rowLabel, format }: { axis: MetricAxis; series: MetricSeries[]; winner: string | null; hidden: Set<string>; hot: string | null; rowLabel?: string; format: (v: number | null | undefined) => string }) {
  const val = (s: MetricSeries) => s.values[0]
  const rows = [...series].sort((a, b) => (val(b) ?? -1) - (val(a) ?? -1))
  const top = Math.max(...series.map(val).filter((v): v is number => typeof v === 'number'))
  return (
    <div className="dc-table-wrap">
      <table className="dc-table chart-values">
        <thead><tr><th scope="col">{rowLabel ?? 'Name'}</th><th scope="col" className="chart-values__num">{axis.label}</th><th scope="col" className="chart-values__num">Δ best</th></tr></thead>
        <tbody>
          {rows.map((s) => {
            const v = val(s)
            const gap = typeof v === 'number' && !axis.lower ? Math.round((v - top) * 100) : null
            const isBest = typeof v === 'number' && v === top && !axis.lower && series.length > 1
            return (
              <tr key={s.id} className={hidden.has(s.id) ? 'is-off' : hot && hot !== s.id ? 'is-faded' : undefined}>
                <th scope="row"><span className="chart__swatch chart__swatch--series" style={s.style} /> {s.id === winner ? '🏆 ' : ''}{s.label}</th>
                <td className={`chart-values__num${isBest ? ' chart-values__best' : ''}`}>{typeof v === 'number' ? (axis.lower ? v : format(v)) : '–'}</td>
                <td className="chart-values__num dc-muted">{gap === null ? '–' : gap === 0 ? 'best' : `${gap} pts`}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export interface MetricChartProps {
  /** box title; the metric count is added after it */
  heading: string
  /** accessible name of the chart */
  title: string
  /** accessible name of the chips under the chart (default: heading + " totals") */
  chipsLabel?: string
  /** header of the first table column */
  rowLabel?: string
  axes: MetricAxis[]
  series: MetricSeries[]
  winner?: string | null
  hidden?: Set<string>
  hot?: string | null
  format?: (v: number | null | undefined) => string
  /** height of the line chart (2 metrics) */
  lineHeight?: number
}

/**
 * One box for a set of metrics, chosen by their count (`metricChartKind`): 3 or more a radar, 2 a line chart, 1 a compact table.
 * Radar and lines show a chip per series (colour, trophy for the winner, `total`). Axes without a `min` use 60%.
 */
export function MetricChart({ heading, title, chipsLabel, rowLabel, axes, series, winner = null, hidden = new Set(), hot = null, format = asPct, lineHeight = 200 }: MetricChartProps) {
  const kind = metricChartKind(axes.length)
  const best = Object.fromEntries(axes.flatMap((a) => (a.best ? [[a.key, a.best]] : [])))
  const minOf = (a: MetricAxis) => a.min ?? FALLBACK_MIN
  const count = `${axes.length} metric${axes.length === 1 ? '' : 's'}`
  const values = (s: MetricSeries) => axes.map((_, k) => s.values[k] ?? null)
  return (
    <div className={`metric-chart${kind === 'table' ? ' metric-chart--table' : ''}`}>
      <h3 className="metric-chart__title">{heading} <span className="dc-faint">· {count}</span></h3>
      {kind === 'radar' && (
        <Radar title={title} winner={winner} hidden={hidden} hot={hot}
          axes={axes.map((a, k) => ({ key: a.key, label: a.label, note: `Δ${spread(series, k)}`, min: minOf(a), best: best[a.key] }))}
          series={series.map((s) => ({ id: s.id, label: s.label, style: s.style, values: values(s) }))} />
      )}
      {kind === 'line' && (
        <MultiLineChart title={title} height={lineHeight} winner={winner} hidden={hidden} hot={hot} best={best}
          groups={axes.map((a) => ({ key: a.key, label: a.label, min: minOf(a) }))}
          series={series.map((s) => ({ id: s.id, style: s.style, values: values(s) }))}
          summary={series.map((s) => `${s.label}: ${axes.map((a, k) => `${a.label} ${format(s.values[k])}`).join(', ')}`)}
          card={(gi) => {
            const a = axes[gi]
            const order = [...series].sort((x, y) => Number(y.id === winner) - Number(x.id === winner) || (y.total ?? -1) - (x.total ?? -1))
            const rows = order.filter((s) => !hidden.has(s.id)).sort((x, y) => (y.values[gi] ?? -1) - (x.values[gi] ?? -1))
            return { title: a.label, footer: `minimum ${format(minOf(a))}`, rows: rows.map((s) => ({ id: s.id, style: s.style, label: s.id === winner ? '🏆' : '', value: format(s.values[gi]), note: '' })) }
          }} />
      )}
      {kind === 'table' && (axes.length === 1
        ? <RankedValues axis={axes[0]} series={series} winner={winner} hidden={hidden} hot={hot} rowLabel={rowLabel} format={format} />
        : <ValuesTable axes={axes} series={series} format={format} rowLabel={rowLabel} />)}
      {kind !== 'table' && (
        <ul className="metric-chart__chips" aria-label={chipsLabel ?? `${heading} totals`}>
          {series.map((s) => ({ s })).sort((a, b) => (b.s.total ?? 0) - (a.s.total ?? 0)).map(({ s }) => (
            <li key={s.id} className={hidden.has(s.id) ? 'is-off' : undefined} title={s.label}>
              <span className="chart__swatch chart__swatch--series" style={s.style} />{s.id === winner ? '🏆' : ''}{format(s.total)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Grid of `MetricChart` boxes (boxes sit inline, a table box too). Put it in a `ChartBoard` next to a `LegendPanel`. */
export function MetricChartGrid({ children }: { children: ReactNode }) {
  return <div className="chart-board__chart metric-grid">{children}</div>
}
