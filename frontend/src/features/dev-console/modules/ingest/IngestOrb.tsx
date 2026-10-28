import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { INGEST_STAGES } from '../../../../api/dev-types'
import type { IngestFileState, IngestRunRecord } from '../../../../api/dev-types'
import { RawLogLink } from '../../components'
import { fileOutcome } from './helpers'
import { fileLog, INGEST_LOG } from './logrefs'
import { failedByStage, orbCounts, orbOutputs, orbPhase, orbRing, orbSources, sourceKind } from './ingest-orb-logic'
import type { OrbOutput } from './ingest-orb-logic'
import './ingest-orb.css'

export type RunView = 'animation' | 'list'

/** Two-option switch between the animated orb and the list view of a run. */
export function RunViewToggle({ view, onChange }: { view: RunView; onChange: (v: RunView) => void }) {
  return (
    <div className="dc-row" role="group" aria-label="Run view">
      <button type="button" className="dc-btn dc-btn--sm" aria-pressed={view === 'animation'} onClick={() => onChange('animation')}>Animation</button>
      <button type="button" className="dc-btn dc-btn--sm" aria-pressed={view === 'list'} onClick={() => onChange('list')}>List</button>
    </div>
  )
}

const W = 700
const H = 330
const ORB = { x: 350, y: 150 }
const ORB_DONE_Y = 165
const ORB_R = 62
const SRC = { x: 10, w: 130 }
const DEST = { x: 560, w: 130 }
const STORE_Y = 55
const INDEX_Y = 120
const FAILED_Y = 196
const MAX_COMETS = 16

const STAGE_SHORT = ['Received', 'Loading', 'Chunking', 'Embedding', 'Vectors', 'Saving']

type CometTone = 'src' | 'dest' | 'bad'
interface Comet { id: number; d: string; tone: CometTone }

const pct = (v: number, of: number) => `${(v / of) * 100}%`
const place = (x: number, y: number, w: number, h?: number): CSSProperties => ({
  left: pct(x, W),
  top: pct(y, H),
  width: pct(w, W),
  ...(h === undefined ? {} : { height: pct(h, H) }),
})
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = (x2 - x1) * 0.45
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}
const arc = (r: number, a0: number, a1: number) => {
  const p = (a: number) => `${(r * Math.cos((a * Math.PI) / 180)).toFixed(2)} ${(r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`
  return `M ${p(a0)} A ${r} ${r} 0 0 1 ${p(a1)}`
}
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** How far a file has come: 2 per finished stage, 1 for a running one. */
function progress(f: IngestFileState): number {
  return INGEST_STAGES.reduce((n, s) => n + (f.stages[s].status === 'done' ? 2 : f.stages[s].status === 'running' ? 1 : 0), 0)
}

function goTo(id: string) {
  const el = document.querySelector<HTMLElement>(`[data-assist-id="${CSS.escape(id)}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' })
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
  el.focus({ preventScroll: true })
}

function OutputBox({ out }: { out: OrbOutput }) {
  const inner = (
    <>
      <span className="io-box__label">{out.label}</span>
      <span className="io-box__value">{out.value}</span>
    </>
  )
  const cls = `io-box io-box--${out.tone}`
  if (out.target.kind === 'log') {
    return <RawLogLink log={out.target.file ? fileLog(out.target.file) : INGEST_LOG} className={cls}>{inner}</RawLogLink>
  }
  const id = out.target.id
  return <button type="button" className={cls} onClick={() => goTo(id)}>{inner}</button>
}

/** Animated view of one ingest run. Everything that moves besides the idle pulse is caused by a change in `run`. */
export function IngestOrb({ run, running }: { run: IngestRunRecord | null; running: boolean }) {
  const phase = orbPhase(run, running)
  const [comets, setComets] = useState<Comet[]>([])
  const [pings, setPings] = useState(0)
  const [boot, setBoot] = useState(phase === 'finished')
  const prev = useRef<IngestRunRecord | null>(null)
  const prevChunks = useRef(0)
  const nextId = useRef(0)

  const sources = useMemo(() => (run ? orbSources(run) : []), [run])
  const counts = useMemo(() => (run ? orbCounts(run) : null), [run])
  const ring = useMemo(() => (run ? orbRing(run) : null), [run])
  const failed = useMemo(() => (run ? failedByStage(run) : []), [run])
  const outputs = useMemo(() => (run && phase === 'finished' ? orbOutputs(run) : []), [run, phase])

  const srcRows = useMemo(() => {
    const step = Math.min(60, 250 / Math.max(1, sources.length))
    const h = Math.max(34, Math.min(46, step - 8))
    return sources.map((s, i) => ({ ...s, y: ORB.y + (i - (sources.length - 1) / 2) * step, h }))
  }, [sources])
  const srcY = useMemo(() => new Map(srcRows.map((s) => [s.kind, s.y])), [srcRows])
  const hasFailed = (counts?.failed ?? 0) > 0

  // One comet per real change between two successive run values.
  useEffect(() => {
    const before = prev.current
    prev.current = run
    const chunks = counts?.chunks ?? 0
    const chunksBefore = prevChunks.current
    prevChunks.current = chunks
    if (!run || !before || before.run_id !== run.run_id || phase !== 'working' || reducedMotion()) return
    const made: Omit<Comet, 'id'>[] = []
    const old = new Map(before.files.map((f) => [f.file, f]))
    for (const f of run.files) {
      const o = old.get(f.file)
      if (!o) continue
      const was = fileOutcome(o)
      const now = fileOutcome(f)
      if (now === 'failed' && was !== 'failed') made.push({ tone: 'bad', d: curve(ORB.x + 58, ORB.y, DEST.x, FAILED_Y) })
      else if (now === 'done' && was !== 'done') {
        made.push({ tone: 'dest', d: curve(ORB.x + 58, ORB.y, DEST.x, STORE_Y) }, { tone: 'dest', d: curve(ORB.x + 58, ORB.y, DEST.x, INDEX_Y) })
      } else if (progress(f) > progress(o)) {
        const y = srcY.get(sourceKind(f.file))
        if (y !== undefined) made.push({ tone: 'src', d: curve(SRC.x + SRC.w, y, ORB.x - 58, ORB.y) })
      }
    }
    if (made.length > 0) setComets((c) => [...c, ...made.map((m) => ({ ...m, id: nextId.current++ }))].slice(-MAX_COMETS))
    if (chunks > chunksBefore) setPings((n) => n + 1)
  }, [run, counts, phase, srcY])

  if (boot && phase === 'working') setBoot(false)

  if (phase === 'idle' || !run || !counts || !ring) {
    return <p className="dc-empty">No run yet. Add files or run the demo files to see progress here.</p>
  }

  const done = phase === 'finished'
  const n = outputs.length
  const step = Math.min(44, 300 / Math.max(1, n))
  const boxH = Math.max(26, step - 6)
  const summary = `${counts.saved} saved, ${counts.failed} failed${done ? '' : `, ${counts.running + counts.queued} in progress`}`
  const t0 = boot ? 150 : 900

  return (
    <div className="io" role="group" aria-label="Ingest run animation">
      <p className="io-sr" aria-live="polite" aria-atomic="true">{summary}</p>
      <div className="io-scroll">
        <div className="io-stage" data-phase={phase} data-boot={boot} style={{ aspectRatio: `${W} / ${H}`, '--io-t0': `${t0}ms` } as CSSProperties}>
          <svg className="io-svg" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
            <g className="io-links">
              {srcRows.map((s) => <path key={s.kind} className="io-link" d={curve(SRC.x + SRC.w, s.y, ORB.x - 58, ORB.y)} />)}
              <path className="io-link" d={curve(ORB.x + 58, ORB.y, DEST.x, STORE_Y)} />
              <path className="io-link" d={curve(ORB.x + 58, ORB.y, DEST.x, INDEX_Y)} />
              {hasFailed && <path className="io-link io-link--bad" d={curve(ORB.x + 58, ORB.y, DEST.x, FAILED_Y)} />}
            </g>
            {done && outputs.map((o, i) => {
              const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1
              const by = ORB_DONE_Y + t * ((n - 1) * step) / 2
              const bx = 470 + 40 * (1 - t * t)
              return <path key={o.id} className={`io-out-link io-out-link--${o.tone}`} pathLength={1} d={curve(ORB.x + 64, ORB_DONE_Y, bx, by)} style={{ animationDelay: `calc(var(--io-t0) + ${i * 120}ms)` }} />
            })}
            <g className="io-orb">
              {[0, 1, 2].map((i) => <circle key={i} className="io-ping" r={ORB_R * 0.6} style={{ animationDelay: `${i * 0.8}s` }} />)}
              {pings > 0 && <circle key={pings} className="io-ping io-ping--once" r={ORB_R * 0.6} />}
              <circle className="io-halo" r={ORB_R} />
              {INGEST_STAGES.map((s, i) => <path key={s} className="io-seg" data-state={ring[s]} d={arc(47, -90 + i * 60 + 4, -90 + (i + 1) * 60 - 4)} />)}
              <circle className="io-body" r={34} />
              <circle className="io-core" r={15} />
            </g>
            <g className="io-comets">
              {comets.map((c) => (
                <g key={c.id} className={`io-comet io-comet--${c.tone}`} style={{ offsetPath: `path("${c.d}")` }} onAnimationEnd={() => setComets((all) => all.filter((x) => x.id !== c.id))}>
                  <line className="io-comet__tail" x1={-24} y1={0} x2={0} y2={0} />
                  <circle r={3.5} />
                </g>
              ))}
            </g>
          </svg>

          <div className="io-bg" aria-hidden={done}>
            <span className="io-cap" style={place(SRC.x, 4, SRC.w)}>Sources</span>
            <span className="io-cap" style={place(DEST.x, 4, DEST.w)}>Destinations</span>
            {srcRows.map((s) => (
              <div key={s.kind} className="io-card" style={place(SRC.x, s.y - s.h / 2, SRC.w, s.h)}>
                <span className="io-card__title">{s.label}</span>
                <span className="io-card__sub">{s.count} {s.count === 1 ? 'file' : 'files'}</span>
              </div>
            ))}
            <div className="io-card" style={place(DEST.x, STORE_Y - 25, DEST.w, 50)}>
              <span className="io-card__title">Vector store</span>
              <span className="io-card__sub">{counts.chunks} chunks</span>
            </div>
            <div className="io-card" style={place(DEST.x, INDEX_Y - 25, DEST.w, 50)}>
              <span className="io-card__title">Document index</span>
              <span className="io-card__sub">{counts.saved} saved {counts.saved === 1 ? 'file' : 'files'}</span>
            </div>
            {hasFailed && (
              <div className="io-card io-card--bad" style={place(DEST.x, FAILED_Y - 26, DEST.w)}>
                <span className="io-card__title">Failed <strong>{counts.failed}</strong></span>
                {failed.map((f) => <span key={f.stage} className="io-card__sub">{f.label}: {f.count}</span>)}
              </div>
            )}
            <ol className="io-pills" style={place(120, 282, 460)}>
              {INGEST_STAGES.map((s, i) => <li key={s} className="io-pill" data-state={ring[s]}>{STAGE_SHORT[i]}</li>)}
            </ol>
          </div>

          {done && (
            <ul className="io-outputs">
              {outputs.map((o, i) => {
                const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1
                const by = ORB_DONE_Y + t * ((n - 1) * step) / 2
                const bx = 470 + 40 * (1 - t * t)
                return (
                  <li key={o.id} className="io-out" style={{ ...place(bx, by - boxH / 2, 170, boxH), animationDelay: `calc(var(--io-t0) + ${i * 120 + 200}ms)` }}>
                    <OutputBox out={o} />
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
      {done && <p className="dc-muted io-hint">Numbers are for this run only.</p>}
    </div>
  )
}
