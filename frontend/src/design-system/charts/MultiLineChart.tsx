import './charts.css'
import { useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import { HoverCard } from './HoverCard'
import type { HoverCardRow } from './HoverCard'
import { useElementWidth } from './chart-utils'

export interface MultiLineGroup {
  key: string
  label: string
  /** minimum acceptable (0-1) of this group; null/undefined = none */
  min?: number | null
}

export interface MultiLineSeries {
  id: string
  /** inline style that sets --series (use seriesStyle(i)) */
  style: CSSProperties
  /** one value (0-1) per group, null = not measured (the line breaks) */
  values: (number | null)[]
}

export interface MultiLineCard {
  title: string
  rows: HoverCardRow[]
  footer?: string
}

export interface MultiLineChartProps {
  title: string
  groups: MultiLineGroup[]
  series: MultiLineSeries[]
  /** per group key: id of the series that is best there (gets a ring and glow) */
  best: Record<string, string>
  winner?: string | null
  hidden?: Set<string>
  /** series under the pointer in the legend; the others fade */
  hot?: string | null
  /** called when the pointer enters or leaves a line */
  onHot?: (id: string | null) => void
  /** draw the dashed minimum line (default true) */
  showMin?: boolean
  height: number
  /** hover card for a group column; leave out for a chart without hover or key navigation */
  card?: (groupIndex: number) => MultiLineCard | null
  /** one screen-reader line per series (the drawing alone is not readable) */
  summary?: string[]
  className?: string
}

const M = { top: 12, right: 16, bottom: 26, left: 34 }
const CARD_W = 236
const short = (t: string, max: number) => (t.length > max ? `${t.slice(0, Math.max(1, max - 1))}…` : t)
const pct = (v: number) => `${Math.round(v * 100)}%`

/** Column under the pointer: x in px from the box edge, `left` = first column's left edge, `slot` = column width. */
export function columnAt(px: number, left: number, slot: number, n: number): number {
  return Math.min(n - 1, Math.max(0, Math.floor((px - left) / Math.max(1, slot))))
}

/** Next column for a key: arrows move (starting at the first/last), Escape clears, anything else keeps it. */
export function stepColumn(cur: number | null, key: string, n: number): number | null {
  if (n <= 0) return null
  if (key === 'Escape') return null
  if (key === 'ArrowRight') return cur === null ? 0 : Math.min(n - 1, cur + 1)
  if (key === 'ArrowLeft') return cur === null ? n - 1 : Math.max(0, cur - 1)
  return cur
}

/** Left edge of the hover card: right of the guide at `x`, flipped to its left near the edge, kept inside the box. */
export function cardLeft(x: number, cardW: number, boxW: number): number {
  const left = x + 10 + cardW <= boxW ? x + 10 : x - 10 - cardW
  return Math.max(0, Math.min(left, boxW - cardW))
}

/**
 * Line chart: x = groups (metrics), one line per series in its colour, y zoomed to the data and the minimum (nearest 10%, no user zoom).
 * The winner's line is thicker with a glow, a missing value breaks the line, the best point per group is ringed, non-winners fade until hovered.
 * With `card`: hover, tap or arrow keys pick a column; a guide line and a hover card list the series.
 */
export function MultiLineChart({ title, groups, series, best, winner = null, hidden, hot = null, onHot, showMin = true, height, card, summary, className = '' }: MultiLineChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const [col, setCol] = useState<number | null>(null)
  const iw = width - M.left - M.right
  const ih = height - M.top - M.bottom
  const slot = iw / Math.max(1, groups.length)
  const x = (gi: number) => M.left + slot * gi + slot / 2
  const minLine = groups.map((g, gi) => ({ gi, g, lv: g.min ?? null })).filter((p): p is { gi: number; g: MultiLineGroup; lv: number } => p.lv !== null)
  const vals = [...series.flatMap((s) => s.values.filter((v): v is number => v !== null)), ...minLine.map((p) => p.lv)]
  const lo = vals.length ? Math.max(0, Math.floor((Math.min(...vals) - 0.02) * 10) / 10) : 0
  const hi = vals.length ? Math.min(1, Math.max(lo + 0.2, Math.ceil((Math.max(...vals) + 0.02) * 10) / 10)) : 1
  const y = (v: number) => M.top + ih - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * ih
  const step = hi - lo <= 0.3 ? 0.05 : hi - lo <= 0.6 ? 0.1 : 0.2
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, k) => Math.round((lo + k * step) * 100) / 100)
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!card) return
    const box = e.currentTarget.getBoundingClientRect()
    setCol(columnAt(e.clientX - box.left, M.left, slot, groups.length))
  }
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!card) return
    const next = stepColumn(col, e.key, groups.length)
    if (next !== col) { e.preventDefault(); setCol(next) }
  }
  const shown = (s: MultiLineSeries) => !hidden?.has(s.id)
  const active = col === null || !card ? null : card(col)
  const cardW = Math.min(CARD_W, width)
  return (
    <div className={`chart ${className}`.trim()} ref={ref}>
      <svg
        width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title} tabIndex={0} className="chart__lines"
        onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setCol(null) }}
        onKeyDown={key} onBlur={() => setCol(null)}
      >
        <title>{title}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line className="chart__grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
            <text className="chart__axis" x={M.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">{pct(t)}</text>
          </g>
        ))}
        {showMin && minLine.length > 0 && (
          <g>
            <polyline className="chart__min" fill="none" points={minLine.map((p) => `${x(p.gi)},${y(p.lv)}`).join(' ')} />
            {minLine.map((p) => <circle key={p.g.key} className="chart__min-dot" cx={x(p.gi)} cy={y(p.lv)} r={2.5}></circle>)}
          </g>
        )}
        {groups.map((g, gi) => <text key={g.key} className="chart__axis" x={x(gi)} y={height - 8} textAnchor="middle">{short(g.label, Math.max(4, Math.floor(slot / 6.5)))}</text>)}
        {col !== null && card && <line className="chart__guide" x1={x(col)} x2={x(col)} y1={M.top} y2={M.top + ih} />}
        {series.map((s) => {
          if (!shown(s)) return null
          const win = s.id === winner
          const fade = hot ? hot !== s.id : !!winner && !win
          const segments: string[] = []
          let cur: string[] = []
          s.values.forEach((v, gi) => {
            if (v === null) { if (cur.length) segments.push(cur.join(' ')); cur = [] } else cur.push(`${x(gi)},${y(v)}`)
          })
          if (cur.length) segments.push(cur.join(' '))
          return (
            <g key={s.id} className={`chart-series${fade ? ' chart--fade' : ''}`} style={s.style} onPointerEnter={() => onHot?.(s.id)} onPointerLeave={() => onHot?.(null)}>
              {win && segments.map((pts, k) => <polyline key={`halo${k}`} className="chart__halo" fill="none" strokeWidth={11} strokeLinejoin="round" strokeLinecap="round" points={pts} />)}
              {segments.map((pts, k) => <polyline key={k} fill="none" strokeWidth={win ? 3.5 : 2} strokeLinejoin="round" strokeLinecap="round" points={pts} />)}
              {s.values.map((v, gi) => v === null ? null : (
                <g key={groups[gi].key}>
                  {best[groups[gi].key] === s.id && (
                    <>
                      <circle className="chart__best-glow" cx={x(gi)} cy={y(v)} r={13} />
                      <circle className="chart__best-ring" cx={x(gi)} cy={y(v)} r={8} fill="none" strokeWidth={2.5} />
                    </>
                  )}
                  <circle className="chart__pt" cx={x(gi)} cy={y(v)} r={win ? 4.5 : 3.5} stroke="none"></circle>
                </g>
              ))}
            </g>
          )
        })}
      </svg>
      {summary && <ul className="chart-sr" aria-label="Values by series">{summary.map((t, i) => <li key={i}>{t}</li>)}</ul>}
      {active && col !== null && <HoverCard title={active.title} left={cardLeft(x(col), cardW, width)} top={M.top} width={cardW} rows={active.rows} footer={active.footer} />}
    </div>
  )
}
