import './scatter-map.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as RKeyboardEvent, MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from 'react'
import { ChartTip, useElementWidth } from '../charts'
import type { Tone, TipState } from '../charts'
import { SwatchList } from './SwatchList'
import { FRESH_FRAME_MS, IDENTITY, NO_FILTER, POINT_DIM, POINT_SHOWN, boxZoomView, centeredView, clusterCentres, countBy, dotRadius, emptyReason, panBy, freshPulseStep, placeLabels, pointStates, toggleFacet, zoomAt, zoomLabel } from './scatter-logic'
import type { ScatterFilter, View } from './scatter-logic'

export interface ScatterPoint { id: string; /** -1..1 */ x: number; /** -1..1, up */ y: number; group: string; snippet?: string
  /** file type (json, md ...); filtered by the Type chips */
  type?: string
  /** id of one of `statuses` when the chunk is not healthy; none (or any other id) means healthy */
  status?: string }
/** `colour` (any CSS colour, e.g. `seriesColor(i)`) overrides `tone`. */
export interface ScatterGroup { id: string; label: string; tone: Tone; colour?: string }
export interface ScatterType { id: string; label: string }
/** A not-healthy state: its dots are drawn in `colour` (a CSS colour, use a token) instead of the group colour; `hollow` draws a ring. */
export interface ScatterStatus {
  id: string; label: string; colour: string; hollow?: boolean
  /** shown in the filter chip instead of the number of dots (for a status whose items have no dot) */
  count?: number
}

export interface ScatterOptions {
  /** dots shrink when zoomed out and grow when zoomed in (else the old fixed large dot, with a glow on every dot) */
  scaleDots: boolean
  /** one colour per group (else every dot is the accent colour) */
  colourByGroup: boolean
  /** legend under the map; clicking an item shows only that group */
  legend: boolean
  /** visible + / - / Reset, double click to zoom, zoom readout, hint line */
  zoomControls: boolean
  /** group names written at the cluster centres */
  labels: boolean
}

export interface ScatterMapProps {
  /** shows a small remove button on each legend chip; the chip itself is not toggled. No prop, no button */
  onRemoveGroup?: (groupId: string, label: string) => void
  /** switches the remove buttons off; the text is the reason, shown as their title */
  removeGroupDisabled?: string
  points: ScatterPoint[]
  groups: ScatterGroup[]
  options: ScatterOptions
  /** accessible name */
  label: string
  height?: number
  types?: ScatterType[]
  statuses?: ScatterStatus[]
  /** the one filter state (groups, types, statuses, hide healthy); pass it together with `onFilterChange` to share it with a ScatterFilterPanel, else the map keeps its own */
  filter?: ScatterFilter
  onFilterChange?: (next: ScatterFilter) => void
  /** selected point id (controlled when `onSelect` is given) */
  selectedId?: string | null
  onSelect?: (id: string | null) => void
  /** ids of freshly added chunks: ringed with a slow pulse (1.4 s) for as long as they are in the set; no animation work when it is empty or `prefers-reduced-motion` is on (then a still ring) */
  freshIds?: ReadonlySet<string>
  /** a request to centre and zoom on a chunk (e.g. a `?focus=` link): handled once per new `seq`; select the chunk yourself with `selectedId` */
  focus?: { id: string; seq: number } | null
}

const PAD = 24
const HIT = 7

/** Canvas scatter for tens of thousands of points: zoom (wheel, buttons, double click, box), pan, hover, selection, legend, labels. Colours are tokens. */
export function ScatterMap({ points, groups, options, label, height = 520, statuses = [], filter: filterProp, onFilterChange, selectedId: selectedProp, onSelect, freshIds, focus, onRemoveGroup, removeGroupDisabled }: ScatterMapProps) {
  const [boxRef, width] = useElementWidth<HTMLDivElement>(800)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState<View>(IDENTITY)
  const viewRef = useRef(view)
  viewRef.current = view
  const [hover, setHover] = useState<number | null>(null)
  const [ownSelected, setOwnSelected] = useState<string | null>(null)
  const [ownFilter, setOwnFilter] = useState<ScatterFilter>(NO_FILTER)
  const filter = filterProp ?? ownFilter
  const setFilter = (f: ScatterFilter) => { if (!filterProp) setOwnFilter(f); onFilterChange?.(f) }
  const selectedId = onSelect ? (selectedProp ?? null) : ownSelected
  const pickId = (id: string | null) => { if (!onSelect) setOwnSelected(id); onSelect?.(id) }
  const indexOfId = useMemo(() => new Map(points.map((p, i) => [p.id, i])), [points])
  const selected = selectedId === null ? null : indexOfId.get(selectedId) ?? null
  const [hoverGroup, setHoverGroup] = useState<string | null>(null)
  const [rubber, setRubber] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const drag = useRef<{ x: number; y: number; moved: number; box: boolean; x0: number; y0: number } | null>(null)
  const anim = useRef(0)
  const [pulse, setPulse] = useState(1)

  // unzoomed pixel position of every point, as typed arrays (27k points stay cheap)
  const base = useMemo(() => {
    const n = points.length
    const bx = new Float32Array(n), by = new Float32Array(n)
    const iw = Math.max(1, width - 2 * PAD), ih = Math.max(1, height - 2 * PAD)
    for (let i = 0; i < n; i++) {
      bx[i] = PAD + ((points[i].x + 1) / 2) * iw
      by[i] = PAD + ((1 - points[i].y) / 2) * ih
    }
    return { bx, by }
  }, [points, width, height])
  const statusById = useMemo(() => new Map(statuses.map((st) => [st.id, st])), [statuses])
  const unhealthy = useMemo(() => new Set(statuses.map((st) => st.id)), [statuses])
  // one bucket per colour: a not-healthy status (drawn in the status colour) or a group (drawn in the folder colour)
  const buckets = useMemo(() => {
    const m = new Map<string, number[]>()
    points.forEach((p, i) => {
      const key = p.status !== undefined && unhealthy.has(p.status) ? `s:${p.status}` : `g:${p.group}`
      const a = m.get(key); if (a) a.push(i); else m.set(key, [i])
    })
    return m
  }, [points, unhealthy])
  const state = useMemo(() => pointStates(points, filter, unhealthy), [points, filter, unhealthy])
  const empty = useMemo(() => emptyReason(points, filter, unhealthy, state), [points, filter, unhealthy, state])
  const centres = useMemo(() => clusterCentres(points.filter((_, i) => state[i] === POINT_SHOWN)), [points, state])
  const counts = useMemo(() => countBy(points, 'group'), [points])

  const animateTo = useCallback((to: View) => {
    cancelAnimationFrame(anim.current)
    const from = viewRef.current
    const t0 = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 220), e = 1 - Math.pow(1 - t, 3)
      const k = from.k * Math.pow(to.k / from.k, e) // geometric, so the zoom feels even
      const fx = to.k === from.k ? e : (k - from.k) / (to.k - from.k)
      setView({ k, tx: from.tx + (to.tx - from.tx) * fx, ty: from.ty + (to.ty - from.ty) * fx })
      if (t < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }, [])
  useEffect(() => () => cancelAnimationFrame(anim.current), [])

  // freshly added chunks: indexes of the ringed dots, and a clock that runs only while there are any
  const freshIdx = useMemo(() => {
    if (!freshIds || freshIds.size === 0) return []
    const out: number[] = []
    for (const id of freshIds) { const i = indexOfId.get(id); if (i !== undefined) out.push(i) }
    return out
  }, [freshIds, indexOfId])
  const animating = freshIdx.length > 0
  useEffect(() => {
    if (!animating) { setPulse(1); return }
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) { setPulse(1); return }
    const t0 = performance.now()
    const id = window.setInterval(() => setPulse(freshPulseStep(performance.now() - t0)), FRESH_FRAME_MS)
    return () => window.clearInterval(id)
  }, [animating])

  // a focus request centres and zooms on that chunk (once per seq)
  const focusDone = useRef(0)
  useEffect(() => {
    if (!focus || focus.seq === focusDone.current) return
    const i = indexOfId.get(focus.id)
    if (i === undefined) return
    focusDone.current = focus.seq
    animateTo(centeredView(base.bx[i], base.by[i], width, height))
  }, [focus, indexOfId, base, width, height, animateTo])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      cancelAnimationFrame(anim.current)
      const r = c.getBoundingClientRect()
      setView((v) => zoomAt(v, e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.002)))
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [])

  // ---- drawing ----
  useLayoutEffect(() => {
    const c = canvasRef.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    const dpr = window.devicePixelRatio || 1
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) { c.width = Math.round(width * dpr); c.height = Math.round(height * dpr) }
    const css = getComputedStyle(c)
    const tok = (n: string) => css.getPropertyValue(n).trim() || 'currentColor'
    const groupById = new Map(groups.map((g) => [g.id, g]))
    const probe = document.createElement('span') // canvas cannot read var(); let the browser resolve a colour once
    c.parentElement?.appendChild(probe)
    const cache = new Map<string, string>()
    const resolve = (col: string) => {
      if (!col.includes('var(')) return col
      let v = cache.get(col)
      if (v === undefined) { probe.style.color = col; v = getComputedStyle(probe).color; cache.set(col, v) }
      return v
    }
    const groupColour = (id: string) => {
      if (!options.colourByGroup) return tok('--accent')
      const g = groupById.get(id)
      if (g?.colour) return resolve(g.colour)
      const t = g?.tone ?? 'muted'
      return typeof t === 'number' ? tok(`--chart-${t}`) : tok('--text-faint')
    }
    const pointColour = (i: number) => {
      const st = points[i].status !== undefined ? statusById.get(points[i].status as string) : undefined
      return st ? resolve(st.colour) : groupColour(points[i].group)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = tok('--surface')
    ctx.fillRect(0, 0, width, height)
    const { k, tx, ty } = view
    const r = dotRadius(k, options.scaleDots)
    const { bx, by } = base
    const drawGroup = (idx: number[], colour: string, alpha: number, glow: boolean, hollow = false) => {
      ctx.fillStyle = colour
      ctx.strokeStyle = colour
      ctx.lineWidth = 1.2
      const passes = glow ? [[r * 2, alpha * 0.16], [r, alpha]] : [[r, alpha]]
      for (const [rad, a] of passes) {
        ctx.globalAlpha = a
        ctx.beginPath()
        const sq = rad < 1.3
        for (let j = 0; j < idx.length; j++) {
          const i = idx[j]
          const x = bx[i] * k + tx, y = by[i] * k + ty
          if (x < -6 || y < -6 || x > width + 6 || y > height + 6) continue
          if (hollow) { const rr = Math.max(rad, 2); ctx.moveTo(x + rr, y); ctx.arc(x, y, rr, 0, Math.PI * 2) }
          else if (sq) ctx.rect(x - rad, y - rad, rad * 2, rad * 2)
          else { ctx.moveTo(x + rad, y); ctx.arc(x, y, rad, 0, Math.PI * 2) }
        }
        if (hollow) ctx.stroke(); else ctx.fill()
      }
    }
    const baseAlpha = options.scaleDots ? 0.8 : 0.9
    for (const [key, idx] of buckets) {
      const dim = idx.filter((i) => state[i] === POINT_DIM)
      if (dim.length) drawGroup(dim, tok('--text-faint'), 0.1, false)
      const shown = idx.filter((i) => state[i] === POINT_SHOWN)
      if (!shown.length) continue
      const isStatus = key.startsWith('s:')
      const st = isStatus ? statusById.get(key.slice(2)) : undefined
      const colour = st ? resolve(st.colour) : groupColour(key.slice(2))
      const hollow = !!st?.hollow
      if (hoverGroup === null) drawGroup(shown, colour, baseAlpha, !options.scaleDots, hollow)
      else {
        const hit = shown.filter((i) => points[i].group === hoverGroup)
        drawGroup(shown.filter((i) => points[i].group !== hoverGroup), colour, 0.18, false, hollow)
        drawGroup(hit, colour, baseAlpha, !options.scaleDots, hollow)
      }
    }
    ctx.globalAlpha = 1
    // freshly added chunks: a pulsing ring in the accent colour (as the old map did)
    if (freshIdx.length) {
      ctx.strokeStyle = tok('--accent-strong')
      ctx.lineWidth = 1.5
      ctx.globalAlpha = pulse
      ctx.beginPath()
      for (const i of freshIdx) {
        if (state[i] !== POINT_SHOWN) continue
        const x = bx[i] * k + tx, y = by[i] * k + ty
        if (x < -10 || y < -10 || x > width + 10 || y > height + 10) continue
        const rr = Math.max(r, 2) + 4
        ctx.moveTo(x + rr, y); ctx.arc(x, y, rr, 0, Math.PI * 2)
      }
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    // hover and selection: a thin glow on that one point only
    for (const i of [selected, hover]) {
      if (i === null) continue
      const x = bx[i] * k + tx, y = by[i] * k + ty
      const col = pointColour(i)
      ctx.save()
      ctx.shadowColor = col
      ctx.shadowBlur = 10
      ctx.fillStyle = col
      ctx.beginPath(); ctx.arc(x, y, Math.max(r, 2) + 0.5, 0, Math.PI * 2); ctx.fill()
      ctx.restore()
      ctx.strokeStyle = tok('--text')
      ctx.lineWidth = i === selected ? 1.6 : 1
      ctx.beginPath(); ctx.arc(x, y, Math.max(r, 2) + 3, 0, Math.PI * 2); ctx.stroke()
    }
    // group names at the cluster centres
    if (options.labels) {
      ctx.font = `600 12px ${css.fontFamily}`
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      const names = new Map(groups.map((g) => [g.id, g.label]))
      const iw = Math.max(1, width - 2 * PAD), ih = Math.max(1, height - 2 * PAD)
      const cand = centres
        .map((m) => {
          const text = names.get(m.id) ?? m.id
          return { id: m.id, text, x: (PAD + ((m.x + 1) / 2) * iw) * k + tx, y: (PAD + ((1 - m.y) / 2) * ih) * k + ty, w: ctx.measureText(text).width + 12, h: 18, weight: m.count }
        })
      const shown = placeLabels(cand, width, height)
      for (const l of cand) {
        if (!shown.has(l.id)) continue
        ctx.globalAlpha = 0.86
        ctx.fillStyle = tok('--ground')
        ctx.beginPath(); ctx.roundRect(l.x - l.w / 2, l.y - l.h / 2, l.w, l.h, 6); ctx.fill()
        ctx.globalAlpha = 1
        ctx.fillStyle = tok('--text')
        ctx.fillText(l.text, l.x, l.y + 0.5)
      }
    }
    if (rubber) {
      const rx = Math.min(rubber.x0, rubber.x1), ry = Math.min(rubber.y0, rubber.y1), rw = Math.abs(rubber.x1 - rubber.x0), rh = Math.abs(rubber.y1 - rubber.y0)
      ctx.globalAlpha = 0.15; ctx.fillStyle = tok('--accent'); ctx.fillRect(rx, ry, rw, rh)
      ctx.globalAlpha = 1; ctx.strokeStyle = tok('--accent'); ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.strokeRect(rx, ry, rw, rh); ctx.setLineDash([])
    }
    probe.remove()
  }, [view, base, buckets, state, centres, groups, statusById, options, hover, selected, hoverGroup, rubber, width, height, points, freshIdx, pulse])

  // ---- input ----
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const nearest = (x: number, y: number): number | null => {
    const { k, tx, ty } = viewRef.current
    const { bx, by } = base
    const reach = Math.max(HIT, dotRadius(k, options.scaleDots) + 2)
    let best = -1, bd = reach * reach
    for (let i = 0; i < points.length; i++) {
      if (state[i] !== POINT_SHOWN) continue
      const dx = bx[i] * k + tx - x
      if (dx > reach || dx < -reach) continue
      const dy = by[i] * k + ty - y
      const d = dx * dx + dy * dy
      if (d < bd) { bd = d; best = i }
    }
    return best < 0 ? null : best
  }
  const onDown = (e: RPointerEvent<HTMLCanvasElement>) => {
    cancelAnimationFrame(anim.current)
    const { x, y } = local(e)
    drag.current = { x, y, x0: x, y0: y, moved: 0, box: options.zoomControls && e.shiftKey }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onMove = (e: RPointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e)
    const d = drag.current
    if (d) {
      d.moved += Math.abs(x - d.x) + Math.abs(y - d.y)
      if (d.moved > 3) {
        setHover(null)
        if (d.box) setRubber({ x0: d.x0, y0: d.y0, x1: x, y1: y })
        else { const dx = x - d.x, dy = y - d.y; setView((v) => panBy(v, dx, dy)) }
      }
      d.x = x; d.y = y
      return
    }
    setHover(nearest(x, y))
  }
  const onUp = (e: RPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const { x, y } = local(e)
    if (d.box && d.moved > 3) {
      setRubber(null)
      if (Math.abs(x - d.x0) > 6 && Math.abs(y - d.y0) > 6) animateTo(boxZoomView(viewRef.current, { x0: d.x0, y0: d.y0, x1: x, y1: y }, width, height))
    } else if (d.moved <= 3) {
      const n = nearest(x, y)
      pickId(n === null || n === selected ? null : points[n].id)
    }
  }
  const onDouble = (e: RMouseEvent<HTMLCanvasElement>) => {
    if (!options.zoomControls) return
    const { x, y } = local(e)
    animateTo(zoomAt(viewRef.current, x, y, 2))
  }
  const zoomBtn = (f: number) => animateTo(zoomAt(viewRef.current, width / 2, height / 2, f))
  const onKey = (e: RKeyboardEvent) => {
    if (e.key === '+' || e.key === '=') zoomBtn(1.5)
    else if (e.key === '-') zoomBtn(1 / 1.5)
    else if (e.key === '0') animateTo(IDENTITY)
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      const dx = e.key === 'ArrowLeft' ? 40 : e.key === 'ArrowRight' ? -40 : 0
      const dy = e.key === 'ArrowUp' ? 40 : e.key === 'ArrowDown' ? -40 : 0
      setView((v) => panBy(v, dx, dy))
    }
  }

  const tip = useMemo<TipState | null>(() => {
    if (hover === null) return null
    const p = points[hover]
    const g = groups.find((m) => m.id === p.group)
    const x = base.bx[hover] * view.k + view.tx, y = base.by[hover] * view.k + view.ty
    return { x, y: y - 12, title: g?.label ?? p.group, rows: [{ label: 'chunk', value: p.id }, ...(p.type ? [{ label: 'type', value: p.type }] : []), ...(p.status ? [{ label: 'status', value: p.status }] : []), ...(p.snippet ? [{ label: 'text', value: p.snippet.slice(0, 60) }] : [])] }
  }, [hover, points, groups, base, view])

  const items = groups.map((g) => ({ id: g.id, label: g.label, tone: g.tone, color: g.colour, meta: (counts.get(g.id) ?? 0).toLocaleString('en'), ...(onRemoveGroup ? { action: { label: `Remove ${g.label}`, onClick: () => onRemoveGroup(g.id, g.label), disabled: removeGroupDisabled } } : {}) }))
  const groupIds = useMemo(() => groups.map((g) => g.id), [groups])
  const legendOn = useMemo<ReadonlySet<string>>(() => filter.groups ?? new Set(groupIds), [filter.groups, groupIds])
  const oneGroup = filter.groups !== null

  return (
    <div className="ds-scatter">
      <div className="chart ds-scatter__box" ref={boxRef}>
        <canvas ref={canvasRef} className="ds-scatter__canvas" style={{ width, height, cursor: undefined }} tabIndex={0} role="img"
          aria-label={`${label}: ${points.length.toLocaleString('en')} points. Plus and minus zoom, arrows pan, 0 resets.`}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { if (!drag.current) setHover(null) }}
          onDoubleClick={onDouble} onKeyDown={onKey} />
        {empty && (
          <div className="ds-scatter__empty" role="status">
            <span>{empty}.</span>
            <button type="button" className="dc-btn dc-btn--sm" onClick={() => setFilter(NO_FILTER)}>Reset filters</button>
          </div>
        )}
        <ChartTip tip={tip} width={width} />
        {options.zoomControls && (
          <>
            <div className="ds-scatter__tools" role="group" aria-label="Zoom">
              <span className="ds-scatter__readout" aria-live="polite">Zoom {zoomLabel(view.k)}</span>
              <button type="button" className="dc-btn dc-btn--sm" aria-label="Zoom in" onClick={() => zoomBtn(1.6)}>+</button>
              <button type="button" className="dc-btn dc-btn--sm" aria-label="Zoom out" onClick={() => zoomBtn(1 / 1.6)}>-</button>
              <button type="button" className="dc-btn dc-btn--sm" aria-label="Reset view" onClick={() => animateTo(IDENTITY)}>Reset</button>
            </div>
            <p className="ds-scatter__hint">Scroll to zoom · double-click to zoom in · drag to pan · hold Shift to draw a zoom box</p>
          </>
        )}
      </div>
      {options.legend && (
        <div className="ds-scatter__legend">
          <SwatchList label="Sources (click one to show only that source)" items={items} selected={legendOn} inline
            onToggle={(id) => setFilter({ ...filter, groups: toggleFacet(filter.groups, id, groupIds) })} onHover={setHoverGroup} />
          <span className="dc-muted ds-scatter__legend-note">{oneGroup ? 'Showing a selection. Click the last selected one again to show all.' : 'Click a source to show only that one.'}</span>
        </div>
      )}
    </div>
  )
}
