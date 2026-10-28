import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as RPointerEvent } from 'react'
import { formatScore } from '../../../../../api/format'
import type { VectorMap, VectorPoint, VectorQueryResult } from '../../../../../api/dev-real'
import { IDENTITY, centerOn, duplicateIds, isStale, panBy, pointLabel, toScreen, zoomAt } from './vectors-logic'
import type { PointTone, View } from './vectors-logic'
import { ChartTip, toneVar, useElementWidth } from '../../../../../design-system'
import type { TipState } from '../../../../../design-system'
import './vectors.css'

const PAD = 28
const DOT = 5

interface Props {
  map: VectorMap
  toneOf: Map<string, PointTone>
  labelOf: Map<string, string>
  colourLabel: string
  selected: string | null
  onSelect: (id: string) => void
  query: VectorQueryResult | null
  focusSeq: number // changes when the page wants the selected dot centred (focus link, list click)
  now: number
  /** optional: only these points are drawn in colour, the rest fade (Sources map demo) */
  highlight?: ReadonlySet<string> | null
}

function starPath(cx: number, cy: number, r: number): string {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const rad = i % 2 === 0 ? r : r * 0.45
    return `${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`
  })
  return `M${pts.join('L')}Z`
}

/** Hand-written SVG scatter: zoom (wheel, buttons), pan (drag), hover tooltip. Colours are token references only. */
export function VectorCanvas({ map, toneOf, labelOf, colourLabel, selected, onSelect, query, focusSeq, now, highlight }: Props) {
  const [boxRef, width] = useElementWidth<HTMLDivElement>(640)
  const height = width < 520 ? 320 : 460
  const box = useMemo(() => ({ w: width, h: height, pad: PAD }), [width, height])
  const [view, setView] = useState<View>(IDENTITY)
  const [tip, setTip] = useState<TipState | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null)
  const byId = useMemo(() => new Map(map.points.map((p) => [p.id, p])), [map])
  const dups = useMemo(() => duplicateIds(map), [map])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      setView((v) => zoomAt(v, e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  const boxNow = useRef(box)
  boxNow.current = box
  useEffect(() => {
    const p = selected ? byId.get(selected) : undefined
    if (p && focusSeq > 0) setView(centerOn(p.x, p.y, boxNow.current, 3))
    // only a new focusSeq recentres: plain selection must not move the map under the cursor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSeq])

  const at = (x: number, y: number) => toScreen(x, y, box, view)
  const press = (e: RPointerEvent) => { drag.current = { x: e.clientX, y: e.clientY, moved: 0 } }
  const move = (e: RPointerEvent) => {
    const d = drag.current
    if (!d || e.buttons !== 1) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    d.x = e.clientX; d.y = e.clientY; d.moved += Math.abs(dx) + Math.abs(dy)
    if (d.moved > 3) { setTip(null); setView((v) => panBy(v, dx, dy)) }
  }
  const release = () => { window.setTimeout(() => { drag.current = null }, 0) }
  const click = (p: VectorPoint) => { if (!drag.current || drag.current.moved <= 3) onSelect(p.id) }
  const zoomBtn = (f: number) => setView((v) => zoomAt(v, width / 2, height / 2, f))

  function showTip(p: VectorPoint) {
    const [sx, sy] = at(p.x, p.y)
    const tone = toneOf.get(p.id) ?? 'muted'
    const rows: TipState['rows'] = [{ label: colourLabel, value: labelOf.get(p.id) ?? '-', tone }]
    if (isStale(p.indexed_at, now)) rows.push({ label: 'state', value: 'stale (> 7 days)' })
    if (dups.has(p.id)) rows.push({ label: 'state', value: 'near-duplicate' })
    setTip({ x: sx, y: sy - 10, title: pointLabel(p), rows })
  }

  const top = query?.top ?? []
  const qxy = query ? at(query.x, query.y) : null
  return (
    <div className="chart vm-canvas" ref={boxRef}>
      <svg ref={svgRef} width={width} height={height} className="vm-svg" role="group" aria-label={`Vector map of ${map.points.length} chunks, coloured by ${colourLabel}`}
        onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerLeave={release}>
        <rect x="0" y="0" width={width} height={height} className="vm-bg" />
        {map.duplicates.map((d) => {
          const a = byId.get(d.a), b = byId.get(d.b)
          if (!a || !b) return null
          const [x1, y1] = at(a.x, a.y), [x2, y2] = at(b.x, b.y)
          return <line key={`${d.a}|${d.b}`} x1={x1} y1={y1} x2={x2} y2={y2} className="vm-dup-line" />
        })}
        {qxy && top.map((t) => {
          const p = byId.get(t.id)
          if (!p) return null
          const [x, y] = at(p.x, p.y)
          return (
            <g key={t.id} className="vm-link">
              <line x1={qxy[0]} y1={qxy[1]} x2={x} y2={y} />
              <text x={(qxy[0] + x) / 2} y={(qxy[1] + y) / 2 - 3} textAnchor="middle" className="vm-score">{formatScore(t.score)}</text>
            </g>
          )
        })}
        {map.points.map((p) => {
          const [x, y] = at(p.x, p.y)
          if (x < -20 || y < -20 || x > width + 20 || y > height + 20) return null
          const stale = isStale(p.indexed_at, now)
          const dim = highlight ? !highlight.has(p.id) : false
          const tone = toneOf.get(p.id) ?? 'muted'
          return (
            <g key={p.id}>
              {dups.has(p.id) && <circle cx={x} cy={y} r={DOT + 5} className="vm-dup" />}
              {p.id === selected && <circle cx={x} cy={y} r={DOT + 4} className="vm-sel" />}
              <circle cx={x} cy={y} r={DOT} className={stale ? 'vm-dot vm-dot--stale' : dim ? 'vm-dot vm-dot--dim' : 'vm-dot'} style={stale ? undefined : { fill: dim ? 'var(--text-faint)' : toneVar(tone) }}
                tabIndex={0} role="button" aria-label={`${pointLabel(p)}, ${labelOf.get(p.id) ?? ''}`}
                onClick={() => click(p)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p.id) } }}
                onPointerEnter={() => showTip(p)} onPointerLeave={() => setTip(null)} onFocus={() => showTip(p)} onBlur={() => setTip(null)} />
            </g>
          )
        })}
        {qxy && <path d={starPath(qxy[0], qxy[1], 11)} className="vm-star"><title>Your question</title></path>}
      </svg>
      <ChartTip tip={tip} width={width} />
      <div className="vm-zoom" role="group" aria-label="Zoom">
        <button type="button" className="dc-btn dc-btn--sm" aria-label="Zoom in" onClick={() => zoomBtn(1.5)}>+</button>
        <button type="button" className="dc-btn dc-btn--sm" aria-label="Zoom out" onClick={() => zoomBtn(1 / 1.5)}>-</button>
        <button type="button" className="dc-btn dc-btn--sm" aria-label="Reset view" onClick={() => setView(IDENTITY)}>Reset</button>
      </div>
    </div>
  )
}
