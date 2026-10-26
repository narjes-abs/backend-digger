import { Fragment, useEffect, useMemo, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ALL_MODES, getVectorChunk, getVectorMap, queryVectors, useBackendStatus } from '../../../../api/dev-real'
import type { RetrievalMode, VectorChunk, VectorMap, VectorPoint, VectorQueryResult } from '../../../../api/dev-real'
import { toneVar } from '../../../../components/charts/chart-utils'
import { BackendOffline, ModulePage } from '../../components'
import { VectorCanvas } from './VectorCanvas'
import { COLOUR_KEYS, duplicateIds, explainedNote, focusId, groupPoints, isStale, pointLabel, summarize } from './vectors-logic'
import type { ColourBy } from './vectors-logic'
import './vectors.css'

const SKIP = new Set(['source'])
const MODE_LABEL: Record<RetrievalMode, string> = { semantic: 'Semantic', keyword: 'Keyword', hybrid: 'Hybrid' }

function useNarrow(): boolean {
  const q = '(max-width: 760px)'
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches === true)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const m = window.matchMedia(q)
    const on = () => setNarrow(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return narrow
}

export default function Module() {
  return (
    <ModulePage title="Vector map" subtitle="Every chunk of the knowledge base as a dot on a 2D map: chunks that mean similar things sit near each other. Colour it, click a dot, or place a question on the map.">
      <VectorMapView />
    </ModulePage>
  )
}

function VectorMapView() {
  const { status, recheck } = useBackendStatus()
  const [params, setParams] = useSearchParams()
  const [map, setMap] = useState<VectorMap>()
  const [error, setError] = useState('')
  const [colourBy, setColourBy] = useState<ColourBy>('source')
  const [selected, setSelected] = useState<string | null>(null)
  const [focusSeq, setFocusSeq] = useState(0)
  const [query, setQuery] = useState<VectorQueryResult | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const narrow = useNarrow()

  useEffect(() => {
    if (status !== 'online') return
    let cancelled = false
    getVectorMap().then((m) => { if (!cancelled) { setMap(m); setNow(Date.now()) } }, (e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [status])

  // ?focus=<chunk id> selects and centres that dot (link from Test lab > Search compare)
  const focusParam = params.get('focus')
  useEffect(() => {
    if (!map) return
    const id = focusId(focusParam, map.points)
    if (id) { setSelected(id); setFocusSeq((n) => n + 1) }
  }, [map, focusParam])

  const grouping = useMemo(() => (map ? groupPoints(map.points, colourBy) : undefined), [map, colourBy])
  const summary = useMemo(() => (map ? summarize(map, now) : undefined), [map, now])

  usePageContext({
    tab: '',
    title: 'Vector map',
    context: {
      chunks: summary?.chunks,
      sources: summary?.sources,
      near_duplicate_pairs: summary?.duplicatePairs,
      stale_share_pct: summary?.stalePct,
      colour_by: colourBy,
      selected_chunk: selected ?? undefined,
      question_placed: query?.query,
      backend: status,
      error: error || undefined,
    },
  })

  function select(id: string, centre = false) {
    setSelected(id)
    if (centre) setFocusSeq((n) => n + 1)
    if (params.get('focus')) { const p = new URLSearchParams(params); p.delete('focus'); setParams(p, { replace: true }) }
  }

  if (status === 'offline') return <BackendOffline onRetry={recheck} />
  if (error) return <p className="dc-card dc-error" role="alert">Could not load the map: {error}</p>
  if (!map || !grouping || !summary) return <p className="dc-muted" role="status">{status === 'checking' ? 'Checking the backend...' : 'Building the map...'}</p>
  if (map.points.length === 0) return <p className="dc-empty">The knowledge base has no chunks yet. Ingest something in Data sources first.</p>

  const selectedPoint = map.points.find((p) => p.id === selected)
  return (
    <>
      <div className="dc-kpis vm-kpis" aria-label="Summary">
        <Kpi id="chunks" label="Chunks" value={summary.chunks} />
        <Kpi id="sources" label="Sources" value={summary.sources} />
        <Kpi id="near-duplicates" label="Near-duplicates" value={summary.duplicatePairs} hint={summary.duplicatePairs ? `${summary.duplicateChunks} chunks, cosine ≥ 0.97` : 'none at cosine ≥ 0.97'} />
        <Kpi id="stale-share" label="Stale share" value={`${summary.stalePct}%`} hint="indexed more than 7 days ago" />
      </div>
      <p className="vm-note" role="note">{explainedNote(summary.explainedPct)}</p>

      <QueryBox onResult={setQuery} result={query} points={map.points} onSelect={(id) => select(id, true)} />

      <div className="vm-toolbar">
        <span className="dc-faint" id="vm-colour-label">Colour by</span>
        <div className="dc-seg" data-assist-id="vectors-colour-by" role="group" aria-labelledby="vm-colour-label">
          {COLOUR_KEYS.map((k) => <button key={k} type="button" className="dc-seg__btn" aria-pressed={colourBy === k} onClick={() => setColourBy(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}
        </div>
      </div>

      <div className="vm-layout">
        <div className="dc-card vm-mapcard" data-assist-id="vectors-map">
          <VectorCanvas map={map} toneOf={grouping.toneOf} labelOf={grouping.labelOf} colourLabel={colourBy} selected={selected} onSelect={(id) => select(id)} query={query} focusSeq={focusSeq} now={now} />
          <ul className="chart__legend vm-legend" aria-label={`Colours by ${colourBy}`}>
            {grouping.groups.map((g) => (
              <li key={g.label}><span className="chart__swatch" style={{ background: toneVar(g.tone) }} />{g.label} <span className="dc-faint">{g.count}</span></li>
            ))}
            <li><span className="chart__swatch vm-swatch--stale" />stale, greyed</li>
            <li><span className="vm-swatch--dup" />near-duplicate, circled</li>
          </ul>
        </div>
        <Panel point={selectedPoint} map={map} now={now} query={query} onSelect={(id) => select(id, true)} onClose={() => setSelected(null)} />
      </div>

      <ChunkList map={map} grouping={grouping} narrow={narrow} selected={selected} now={now} onSelect={(id) => select(id, true)} />
    </>
  )
}

function Kpi({ id, label, value, hint }: { id: string; label: string; value: string | number; hint?: string }) {
  return (
    <div className="dc-kpi" data-assist-id={`vectors-kpi-${id}`}>
      <div className="dc-kpi__label">{label}</div>
      <div className="dc-kpi__value">{value}</div>
      {hint && <div className="dc-kpi__hint">{hint}</div>}
    </div>
  )
}

function QueryBox({ onResult, result, points, onSelect }: { onResult: (r: VectorQueryResult | null) => void; result: VectorQueryResult | null; points: VectorPoint[]; onSelect: (id: string) => void }) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<RetrievalMode>('hybrid')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const byId = useMemo(() => new Map(points.map((p) => [p.id, p])), [points])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const q = text.trim()
    if (!q || running) return
    setRunning(true)
    setError('')
    try { onResult(await queryVectors(q, mode)) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setRunning(false) }
  }
  return (
    <section className="dc-card vm-query" data-assist-id="vectors-query" aria-label="Place a question on the map">
      <form className="vm-query__form" onSubmit={(e) => { void submit(e) }}>
        <input className="dc-input" aria-label="Question" placeholder="Type a question to see where it lands and which chunks are nearest" value={text} onChange={(e) => setText(e.target.value)} />
        <select className="dc-input vm-query__mode" aria-label="Search mode" value={mode} onChange={(e) => setMode(e.target.value as RetrievalMode)}>
          {ALL_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={running || !text.trim()}>{running ? 'Placing...' : 'Place on map'}</button>
        {result && <button type="button" className="dc-btn" onClick={() => onResult(null)}>Clear</button>}
      </form>
      {error && <p className="dc-error vm-query__err" role="alert">Could not place the question: {error}</p>}
      {result && (
        <div className="vm-top">
          <p className="dc-muted vm-top__head">Star = "{result.query}". Top {result.top.length} by {MODE_LABEL[result.mode as RetrievalMode] ?? result.mode}, with scores:</p>
          <ol className="vm-top__list">
            {result.top.map((t) => {
              const p = byId.get(t.id)
              return <li key={t.id}><button type="button" className="dc-btn dc-btn--ghost" onClick={() => onSelect(t.id)}>{p ? pointLabel(p) : t.id}</button> <b>{t.score.toFixed(2)}</b></li>
            })}
          </ol>
        </div>
      )}
    </section>
  )
}

function Panel({ point, map, now, query, onSelect, onClose }: { point?: VectorPoint; map: VectorMap; now: number; query: VectorQueryResult | null; onSelect: (id: string) => void; onClose: () => void }) {
  const [chunk, setChunk] = useState<VectorChunk>()
  const [failed, setFailed] = useState('')
  const id = point?.id
  useEffect(() => {
    setChunk(undefined); setFailed('')
    if (!id) return
    let cancelled = false
    getVectorChunk(id).then((c) => { if (!cancelled) setChunk(c) }, (e: unknown) => { if (!cancelled) setFailed(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [id])

  if (!point) return <aside className="dc-card vm-panel" aria-label="Chunk"><p className="dc-empty">Click a dot to read its chunk.</p></aside>
  const partners = map.duplicates.filter((d) => d.a === point.id || d.b === point.id).map((d) => ({ id: d.a === point.id ? d.b : d.a, cosine: d.cosine }))
  const hit = query?.top.find((t) => t.id === point.id)
  const meta = Object.entries(chunk?.metadata ?? {}).filter(([k]) => !SKIP.has(k))
  return (
    <aside className="dc-card vm-panel" aria-label="Chunk">
      <div className="dc-card__head">
        <h2 className="dc-card__title">{pointLabel(point)}</h2>
        <button type="button" className="dc-btn dc-btn--sm" onClick={onClose}>Close</button>
      </div>
      <div className="vm-badges">
        {isStale(point.indexed_at, now) && <span className="dc-tag dc-tag--warn">stale</span>}
        {partners.length > 0 && <span className="dc-tag dc-tag--warn">near-duplicate</span>}
        {hit && <span className="dc-tag dc-tag--ok">rank {hit.rank}, score {hit.score.toFixed(2)}</span>}
        {point.team && <span className="dc-tag">{point.team}</span>}
        {point.status && <span className="dc-tag">{point.status}</span>}
      </div>
      {failed ? <p className="dc-error" role="alert">Could not load the chunk: {failed}</p> : <pre className="vm-text" tabIndex={0}>{chunk ? chunk.text : point.snippet}</pre>}
      {partners.length > 0 && (
        <p className="vm-partners">Near-identical to: {partners.map((p) => <Fragment key={p.id}><button type="button" className="dc-btn dc-btn--ghost" onClick={() => onSelect(p.id)}>{p.id}</button> ({p.cosine.toFixed(2)}) </Fragment>)}</p>
      )}
      <details className="vm-details">
        <summary>Details</summary>
        <dl className="vm-meta">
          <dt>Chunk id</dt><dd>{point.id}</dd>
          {point.api_key && <><dt>api_key</dt><dd>{point.api_key}</dd></>}
          {point.indexed_at && <><dt>indexed_at</dt><dd>{point.indexed_at}</dd></>}
          {meta.filter(([k]) => !['api_key', 'indexed_at'].includes(k)).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></Fragment>)}
        </dl>
      </details>
    </aside>
  )
}

function ChunkList({ map, grouping, narrow, selected, now, onSelect }: { map: VectorMap; grouping: ReturnType<typeof groupPoints>; narrow: boolean; selected: string | null; now: number; onSelect: (id: string) => void }) {
  const dups = useMemo(() => duplicateIds(map), [map])
  const list = (
    <ul className="vm-list">
      {map.points.map((p) => (
        <li key={p.id}>
          <button type="button" className="vm-list__item" aria-current={p.id === selected ? 'true' : undefined} onClick={() => onSelect(p.id)}>
            <span className="chart__swatch" style={{ background: isStale(p.indexed_at, now) ? 'var(--text-faint)' : toneVar(grouping.toneOf.get(p.id) ?? 'muted') }} />
            <span className="vm-list__src"><b>{pointLabel(p)}</b> <span className="dc-faint">{grouping.labelOf.get(p.id)}</span>{dups.has(p.id) && <> <span className="dc-tag dc-tag--warn">duplicate</span></>}</span>
            <span className="vm-list__snip">{p.snippet}</span>
          </button>
        </li>
      ))}
    </ul>
  )
  if (narrow) return <section className="vm-listwrap" aria-label="Chunk list"><h2 className="vm-list__title">Chunks</h2>{list}</section>
  return <details className="vm-listwrap"><summary className="vm-list__title">Show chunk list ({map.points.length})</summary>{list}</details>
}
