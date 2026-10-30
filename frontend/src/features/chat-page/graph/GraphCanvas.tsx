import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ResultData } from '../../../api/types'
import { computeLayout, curve, evidenceFor } from './layout'
import type { Box } from './layout'
import { groupInfo, meterSegments, SCRAPER_DESCRIPTION, SCRAPER_PLACEHOLDER } from './leaves'
import type { Leaf } from './leaves'
import './graph.css'

export type BrainState = 'idle' | 'searching' | 'answered' | 'nothing'
export interface GraphCanvasProps {
  leaves: Leaf[]
  brainState: BrainState
  selectedLeafId: string | null
  selectedResultId: string | null
  onSelectLeaf(id: string | null): void
  onSelectResult(id: string): void
}

type NodeState = 'idle' | 'searching' | 'found' | 'selected' | 'dimmed'

const PHONE_PAGE_MAX = 768 // page narrower than this: phone layout
const DESKTOP_MIN = 480 // container narrower than this: phone layout
const BRAIN_LABEL: Record<BrainState, string> = {
  idle: 'Assistant ready',
  searching: 'Assistant is searching',
  answered: 'Assistant answered',
  nothing: 'Assistant found nothing',
}

const SLIDE_SPEED = 40 // px per second

/** One line of text that slides sideways (CSS) when it is wider than its box. */
function Slide({ text, className, children }: { text: string; className?: string; children?: ReactNode }) {
  const boxRef = useRef<HTMLSpanElement>(null)
  const ref = useRef<HTMLSpanElement>(null)
  const [over, setOver] = useState(0)
  useLayoutEffect(() => {
    const box = boxRef.current
    const el = ref.current
    if (!box || !el) return
    // Measure against the outer box: the inner text changes width while it slides,
    // and measuring it would switch the slide off and on again (flicker).
    const measure = () => {
      const o = Math.max(0, Math.ceil(el.scrollWidth - box.clientWidth))
      setOver((p) => (p === o ? p : o))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [text])
  const style = {
    '--gc-shift': `${-over}px`,
    // 60% of each cycle is movement, 40% is the pauses at both ends
    '--gc-dur': `${Math.max(2, over / SLIDE_SPEED / 0.6)}s`,
  } as React.CSSProperties
  return (
    <span ref={boxRef} className={`gc-slide ${className ?? ''}`} data-overflow={over > 0} style={style}>
      <span ref={ref} className="gc-slide-text">{children ?? text}</span>
    </span>
  )
}

function Meter({ score }: { score: number }) {
  const on = meterSegments(score)
  return (
    <span className="gc-meter" role="img" aria-label={`match ${on} of 3`}>
      {[1, 2, 3].map((i) => (
        <span key={i} className={i <= on ? 'gc-seg gc-seg-on' : 'gc-seg'} />
      ))}
    </span>
  )
}

function leafAria(leaf: Leaf): string {
  const parts = [`${leaf.label}`, `${leaf.count} ${leaf.count === 1 ? 'result' : 'results'}`, `match ${meterSegments(leaf.bestScore)} of 3`]
  if (leaf.hasConflict) parts.push('sources disagree')
  if (leaf.hasDeprecated) parts.push('includes deprecated')
  return parts.join(', ')
}

/** The "Scraper" placeholder: looks like a card, has no results to open; hover or focus slides the text. */
function PlaceholderCard({ style }: { style?: React.CSSProperties }) {
  return (
    <button type="button" id={SCRAPER_PLACEHOLDER.id} className="gc-leaf gc-leaf-soon" aria-label={`Scraper, coming later. ${SCRAPER_DESCRIPTION}`} title={SCRAPER_DESCRIPTION} style={style}>
      <span className="gc-leaf-icon" aria-hidden="true">&lt;/&gt;</span>
      <span className="gc-leaf-body">
        <span className="gc-leaf-top">
          <Slide className="gc-leaf-label" text="Scraper" />
          <span className="gc-tag gc-tag-soon">Coming later</span>
        </span>
        <Slide className="gc-leaf-desc" text={SCRAPER_DESCRIPTION} />
      </span>
    </button>
  )
}

function LeafCard({ leaf, state, selected, style, onClick }: {
  leaf: Leaf
  state: NodeState
  selected: boolean
  style?: React.CSSProperties
  onClick(): void
}) {
  const info = leaf.kind === 'other' ? { label: leaf.label, icon: '…', colorVar: 'var(--group-other)' } : groupInfo(leaf.group ?? '')
  return (
    <button
      type="button"
      id={leaf.id}
      className="gc-leaf"
      data-state={state}
      aria-pressed={selected}
      aria-label={leafAria(leaf)}
      title={leaf.label}
      style={{ ...style, ['--gc-group' as string]: info.colorVar }}
      onClick={onClick}
    >
      <span className="gc-leaf-icon" aria-hidden="true">{info.icon}</span>
      <span className="gc-leaf-body">
        <span className="gc-leaf-top">
          {leaf.kind === 'group' && <span className="gc-leaf-count">{leaf.count}</span>}
          <Slide className="gc-leaf-label" text={leaf.label} />
        </span>
        <span className="gc-leaf-bottom">
          <Meter score={leaf.bestScore} />
          {leaf.hasDeprecated && <span className="gc-tag gc-tag-dep">deprecated</span>}
        </span>
      </span>
      {leaf.hasConflict && <span className="gc-dot" title="Sources disagree" aria-hidden="true" />}
    </button>
  )
}

function sourceLine(r: ResultData): string {
  const e = r.evidence[0]
  if (!e) return r.team ?? r.title
  const base = e.source.split(/[\\/]/).filter(Boolean).pop() ?? e.source
  return e.location ? `${base} \u00b7 ${e.location}` : base
}

function fullText(r: ResultData): string {
  const e = r.evidence[0]
  const lines = [`${r.method} ${r.path}`, r.title]
  if (e) lines.push(`${e.source} ${e.location}`.trim(), e.snippet)
  else lines.push(r.match_reason)
  return lines.join('\n')
}

function EvidenceItem({ result, state, showGroup, style, onClick }: {
  result: ResultData
  state: NodeState
  showGroup: boolean
  style?: React.CSSProperties
  onClick(): void
}) {
  const info = groupInfo(result.group)
  const deprecated = result.status === 'deprecated'
  const aria = `${result.method} ${result.path}, ${result.title}, from ${info.label}, match ${meterSegments(result.score)} of 3${deprecated ? ', deprecated' : ''}`
  return (
    <button
      type="button"
      id={`evidence-${result.id}`}
      className="gc-ev"
      data-state={state}
      aria-label={aria}
      aria-pressed={state === 'selected'}
      title={fullText(result)}
      style={{ ...style, ['--gc-group' as string]: info.colorVar }}
      onClick={onClick}
    >
      <Slide className="gc-ev-name" text={`${result.method} ${result.path}`}>
        <span className="gc-ev-method">{result.method}</span> {result.path}
      </Slide>
      <span className="gc-ev-meta">
        {showGroup && <span className="gc-ev-group">{info.label}</span>}
        <Slide className="gc-ev-src" text={sourceLine(result)} />
      </span>
      <span className="gc-ev-foot">
        <Meter score={result.score} />
        {deprecated && <span className="gc-tag gc-tag-dep">deprecated</span>}
        {result.platforms.length > 0 && <span className="gc-ev-plat">{result.platforms.join(' + ')}</span>}
      </span>
    </button>
  )
}

const BRAIN_MOVE = 0.6 // s, brain glides from the middle to its place
const LINK_STEP = 0.12 // s between one link and the next
const LINK_DRAW = 0.5 // s to draw one link

function Brain({ state, size, pulse = false, children }: { state: BrainState; size: number; pulse?: boolean; children?: ReactNode }) {
  const c = size / 2
  return (
    <svg
      className="gc-brain"
      data-state={state}
      id="brain"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={BRAIN_LABEL[state]}
    >
      {pulse && [0, 1, 2].map((i) => (
        <circle key={i} className="gc-brain-pulse" cx={c} cy={c} r={c * 0.6} style={{ animationDelay: `${i * 0.8}s` }} />
      ))}
      <circle className="gc-brain-halo" cx={c} cy={c} r={c * 0.98} />
      <circle className="gc-brain-ring" cx={c} cy={c} r={c * 0.78} />
      <circle className="gc-brain-body" cx={c} cy={c} r={c * 0.6} />
      <circle className="gc-brain-core" cx={c} cy={c} r={c * 0.26} />
      {children}
    </svg>
  )
}

export function GraphCanvas(props: GraphCanvasProps) {
  const { leaves, brainState, selectedLeafId, selectedResultId, onSelectLeaf, onSelectResult } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 520 })
  const [pageW, setPageW] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth))

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const read = () => {
      const w = Math.round(el.clientWidth)
      const h = Math.round(el.clientHeight)
      if (w > 0 && h > 0) setSize((s) => (s.w === w && s.h === h ? s : { w, h }))
    }
    const onWin = () => setPageW(window.innerWidth)
    read()
    onWin()
    window.addEventListener('resize', onWin)
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', onWin)
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', onWin)
    }
  }, [])

  const selected = leaves.find((l) => l.id === selectedLeafId)
  const evidence = evidenceFor(selected, leaves)
  const cards = leaves.length ? [...leaves, SCRAPER_PLACEHOLDER] : leaves
  const phone = size.w < DESKTOP_MIN || pageW < PHONE_PAGE_MAX

  const leafState = (l: Leaf): NodeState => {
    if (selectedLeafId === l.id) return 'selected'
    if (selectedLeafId !== null && selected) return 'dimmed'
    return brainState === 'searching' ? 'searching' : 'found'
  }
  const resultState = (r: ResultData): NodeState => {
    if (selectedResultId === r.id) return 'selected'
    if (selectedResultId !== null && evidence.some((e) => e.id === selectedResultId)) return 'dimmed'
    return 'found'
  }
  const toggle = (l: Leaf) => onSelectLeaf(selectedLeafId === l.id ? null : l.id)
  const showGroup = selected?.kind === 'other' || selected?.group === 'suggested'

  if (phone) {
    const shown = evidence
    return (
      <div ref={rootRef} className={leaves.length ? 'gc-root gc-phone' : 'gc-root gc-phone gc-phone-empty'} data-brain={brainState}>
        <div className="gc-phone-row" role="group" aria-label="Result groups">
          <Brain state={brainState} size={leaves.length ? 56 : 96} pulse={!leaves.length && brainState !== 'nothing'} />
          {brainState === 'nothing' && <span className="gc-nothing-label">nothing found</span>}
          {cards.map((l) => l.kind === 'placeholder' ? <PlaceholderCard key={l.id} /> : (
            <LeafCard key={l.id} leaf={l} state={leafState(l)} selected={selectedLeafId === l.id} onClick={() => toggle(l)} />
          ))}
        </div>
        {selected && (
          <ul className="gc-phone-list" aria-label={`Evidence for ${selected.label}`}>
            {shown.map((r) => (
              <li key={r.id}>
                <EvidenceItem result={r} state={resultState(r)} showGroup={showGroup} onClick={() => onSelectResult(r.id)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  const layout = computeLayout(size.w, size.h, cards, selected, evidence)
  const { brain } = layout
  const boxStyle = (b: Box): React.CSSProperties => ({ left: b.x, top: b.y, width: b.w, height: b.h, ['--gc-h' as string]: `${b.h}px` })
  const selLayout = layout.leaves.find((x) => x.leaf.id === selectedLeafId)

  return (
    <div ref={rootRef} className="gc-root" data-brain={brainState}>
      <svg className="gc-links" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden="true">
        {layout.leaves.map(({ leaf, box }, i) => (
          <path
            key={leaf.id}
            id={`link-${leaf.id}`}
            className="gc-link gc-link-leaf"
            data-state={leafState(leaf)}
            pathLength={1}
            style={{ animationDelay: `${BRAIN_MOVE + i * LINK_STEP}s` }}
            d={curve({ x: brain.x + brain.r * 0.9, y: brain.y }, { x: box.x, y: box.y + box.h / 2 })}
          />
        ))}
        {selLayout &&
          layout.evidence.map(({ result, box }, i) => {
            const d = curve({ x: selLayout.box.x + selLayout.box.w, y: selLayout.box.y + selLayout.box.h / 2 }, { x: box.x, y: box.y + box.h / 2 })
            // the link is dashed, so a solid copy in a mask does the drawing
            const mask = `mask-ev-${selLayout.leaf.id}-${result.id}`
            return (
              <g key={`${selLayout.leaf.id}-${result.id}`}>
                <mask id={mask} maskUnits="userSpaceOnUse" x={0} y={0} width={size.w} height={size.h}>
                  <path className="gc-link-draw" d={d} pathLength={1} style={{ animationDelay: `${i * LINK_STEP}s` }} />
                </mask>
                <path
                  id={`link-evidence-${result.id}`}
                  className="gc-link gc-link-ev"
                  data-state={resultState(result)}
                  mask={`url(#${mask})`}
                  d={d}
                />
              </g>
            )
          })}
      </svg>

      <div className="gc-brain-wrap" style={{ left: brain.x - brain.r * 1.3, top: brain.y - brain.r * 1.3 }}>
        <Brain state={brainState} size={brain.r * 2.6} pulse={!leaves.length && brainState !== 'nothing'} />
        {brainState === 'nothing' && <span className="gc-nothing-label">nothing found</span>}
      </div>

      {layout.leaves.map(({ leaf, box }, i) => leaf.kind === 'placeholder' ? (
        <PlaceholderCard key={leaf.id} style={{ ...boxStyle(box), animationDelay: `${BRAIN_MOVE + i * LINK_STEP + LINK_DRAW * 0.7}s` }} />
      ) : (
        <LeafCard
          key={leaf.id}
          leaf={leaf}
          state={leafState(leaf)}
          selected={selectedLeafId === leaf.id}
          style={{ ...boxStyle(box), animationDelay: `${BRAIN_MOVE + i * LINK_STEP + LINK_DRAW * 0.7}s` }}
          onClick={() => toggle(leaf)}
        />
      ))}

      {layout.evidence.map(({ result, box }, i) => (
        <EvidenceItem
          key={`${selectedLeafId}-${result.id}`}
          result={result}
          state={resultState(result)}
          showGroup={showGroup}
          style={{ ...boxStyle(box), animationDelay: `${i * LINK_STEP + LINK_DRAW * 0.7}s` }}
          onClick={() => onSelectResult(result.id)}
        />
      ))}
      {layout.more && (
        <div
          key={selectedLeafId}
          id="evidence-more"
          className="gc-more"
          data-state="found"
          style={{ ...boxStyle(layout.more), animationDelay: `${layout.evidence.length * LINK_STEP + LINK_DRAW * 0.7}s` }}
        >
          +{layout.moreCount} more
        </div>
      )}
    </div>
  )
}
