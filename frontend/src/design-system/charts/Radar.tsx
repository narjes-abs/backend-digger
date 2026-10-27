import './charts.css'
import type { CSSProperties } from 'react'

export interface RadarAxis {
  key: string
  label: string
  /** muted text after the label, e.g. "Δ4" */
  note?: string
  /** minimum acceptable (0-1): one point of the dashed minimum polygon */
  min: number
  /** id of the series that is best on this axis (gets a ring) */
  best?: string | null
}

export interface RadarSeries {
  id: string
  label: string
  /** inline style that sets --series (use seriesStyle(i)) */
  style: CSSProperties
  /** one value (0-1) per axis, null = not measured (the series is not drawn) */
  values: (number | null)[]
}

export interface RadarProps {
  title: string
  /** 3 or more axes; fewer would draw a line, so add an axis first (see MIN_RADAR_AXES) */
  axes: RadarAxis[]
  series: RadarSeries[]
  /** series drawn thick with a glow */
  winner?: string | null
  hidden?: Set<string>
  /** series under the pointer in the legend; the others fade */
  hot?: string | null
}

/** A radar needs at least this many axes to be a shape. */
export const MIN_RADAR_AXES = 3

const short = (t: string, max: number) => (t.length > max ? `${t.slice(0, Math.max(1, max - 1))}…` : t)
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`)

/** Value-axis range zoomed to the data and the minimum: 5% steps, at least 15 points tall. */
export function zoomRange(values: number[]): { lo: number; hi: number } {
  if (!values.length) return { lo: 0, hi: 1 }
  const lo = Math.max(0, Math.floor((Math.min(...values) - 0.01) * 20) / 20)
  const hi = Math.min(1, Math.max(lo + 0.15, Math.ceil((Math.max(...values) + 0.01) * 20) / 20))
  return { lo, hi }
}

const CX = 210, CY = 160, R = 120
const ang = (i: number, n: number) => -Math.PI / 2 + (2 * Math.PI * i) / n

/** Radar: one axis per metric, one polygon per series, winner thick with a glow, dashed yellow polygon = minimum acceptable, best point per axis ringed.
 *  The rings are zoomed to the data and the minimum, with a small hole in the middle so the shapes keep their distance. */
export function Radar({ title, axes, series, winner = null, hidden, hot = null }: RadarProps) {
  const n = axes.length
  const at = (i: number, v: number) => `${CX + Math.cos(ang(i, n)) * R * v},${CY + Math.sin(ang(i, n)) * R * v}`
  const all = [...series.flatMap((s) => s.values.filter((v): v is number => typeof v === 'number')), ...axes.map((a) => a.min)]
  const { lo, hi } = zoomRange(all)
  const frac = (v: number) => 0.05 + 0.95 * (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)
  const step = hi - lo <= 0.3 ? 0.05 : hi - lo <= 0.6 ? 0.1 : 0.2
  const rings = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, k) => Math.round((lo + k * step) * 100) / 100)
  const poly = (f: (k: number) => number | null) => (axes.every((_, k) => f(k) !== null) ? axes.map((_, k) => at(k, frac(f(k) as number))).join(' ') : null)
  const text = (s: RadarSeries) => `${s.label}: ${axes.map((a, k) => `${a.label} ${pct(s.values[k])}`).join(', ')}`
  const minPoly = poly((k) => axes[k].min)
  return (
    <>
      <svg className="chart-radar" viewBox="-30 0 480 330" role="img" aria-label={title}>
        <title>{title}</title>
        {rings.map((t) => <polygon key={t} className="chart__grid" fill="none" points={axes.map((_, k) => at(k, frac(t))).join(' ')} />)}
        {rings.map((t) => <text key={`l${t}`} className="chart__axis" x={CX + 4} y={CY - frac(t) * R + 3}>{Math.round(t * 100)}%</text>)}
        {axes.map((a, k) => {
          const c = Math.cos(ang(k, n)), s = Math.sin(ang(k, n))
          return (
            <g key={a.key}>
              <line className="chart__grid" x1={CX} y1={CY} x2={CX + c * R} y2={CY + s * R} />
              <text className="chart__axis" x={CX + c * (R + 10)} y={CY + s * (R + 10) + (s > 0.5 ? 8 : s < -0.5 ? -2 : 3)} textAnchor={c > 0.3 ? 'start' : c < -0.3 ? 'end' : 'middle'}>{short(a.label, 14)}{a.note ? ` ${a.note}` : ''}</text>
            </g>
          )
        })}
        {minPoly && <polygon className="chart__min" fill="none" points={minPoly} />}
        {series.map((s) => {
          const win = s.id === winner
          const p = poly((k) => s.values[k])
          if (!p || hidden?.has(s.id)) return null
          return (
            <g key={s.id} className={`chart-series${(hot ? hot !== s.id : !!winner && !win) ? ' chart--fade' : ''}`} style={s.style}>
              {win && <polygon className="chart__halo" fill="none" strokeWidth={10} strokeLinejoin="round" points={p} />}
              <polygon fillOpacity={0.08} strokeWidth={win ? 3.5 : 2} strokeLinejoin="round" points={p}><title>{text(s)}</title></polygon>
              {axes.map((a, k) => {
                if (a.best !== s.id) return null
                const [cx, cy] = at(k, frac(s.values[k] as number)).split(',')
                return <circle key={a.key} className="chart__best-ring" cx={cx} cy={cy} r={7} fill="none" strokeWidth={2.5} />
              })}
            </g>
          )
        })}
      </svg>
      <ul className="chart-sr" aria-label="Values by series">{series.map((s) => <li key={s.id}>{text(s)}</li>)}</ul>
    </>
  )
}
