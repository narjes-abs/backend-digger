import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ALL_MODES, getVectorMap, isRealDevApi, searchRetrieval, useBackendStatus } from '../../../api/dev-real'
import type { RetrievalMode, VectorMap } from '../../../api/dev-real'
import { Callout, Fold, MiniScatter, StatusTag, SwatchList, Tile, TileGrid, tileAt } from '../../../design-system'
import type { SwatchItem } from '../../../design-system'
import { ModulePage } from '../components'
import { getSources } from '../modules/ingest/ingest-api'
import type { LiveDocStatus, LiveSource } from '../modules/ingest/ingest-logic'
import { VectorCanvas } from '../modules/vectors/VectorCanvas'
import { groupPoints } from '../modules/vectors/vectors-logic'
import { DEMOS, formatChunks, highlightIds, hitRowsOf, parseDemo, pointIdsOf, rowOfSource, sourceOfPoint, sourceRows, toggleId, unlistedCount } from './sources-map-logic'
import type { HitRow, SourceRow } from './sources-map-logic'
import { mockMap, mockSearch, mockSources } from './sources-map-mock'
import './sources-map.css'

const STATUS_TONE: Record<LiveDocStatus, 'ok' | 'warn' | 'bad' | undefined> = { indexed: 'ok', stale: 'warn', failed: 'bad', indexing: undefined }
const MODE_LABEL: Record<RetrievalMode, string> = { semantic: 'Semantic', keyword: 'Keyword', hybrid: 'Hybrid' }

interface Data { origin: 'real' | 'sample'; sources: LiveSource[]; map: VectorMap }
type Load = { state: 'loading' } | { state: 'error'; error: string } | { state: 'empty' } | ({ state: 'ready' } & Data)

/** Real endpoints when the backend is up (read only), the built-in sample when it is offline or the owner asks for it. */
function useSourcesMapData(): { load: Load; showSample: () => void } {
  const { status } = useBackendStatus()
  const [fetched, setFetched] = useState<Load>({ state: 'loading' })
  const [forced, setForced] = useState(false)
  const sample = useMemo<Load>(() => ({ state: 'ready', origin: 'sample', sources: mockSources(), map: mockMap() }), [])
  const useMock = forced || !isRealDevApi() || status === 'offline'
  useEffect(() => {
    if (useMock || status !== 'online') return
    let cancelled = false
    Promise.all([getSources(), getVectorMap()]).then(
      ([sources, map]) => { if (!cancelled) setFetched(map.points.length === 0 ? { state: 'empty' } : { state: 'ready', origin: 'real', sources, map }) },
      (e: unknown) => { if (!cancelled) setFetched({ state: 'error', error: e instanceof Error ? e.message : String(e) }) },
    )
    return () => { cancelled = true }
  }, [status, useMock])
  return { load: useMock ? sample : fetched, showSample: () => setForced(true) }
}

export default function SourcesMapPage() {
  const [params, setParams] = useSearchParams()
  const demo = parseDemo(params.get('demo'))
  const { load, showSample } = useSourcesMapData()
  return (
    <ModulePage title="Sources map" subtitle="Which source each point on the vector map comes from. Pick a demo, then select sources or ask a question."
      actions={
        <div className="dc-seg" role="group" aria-label="Demo">
          {DEMOS.map((d) => <button key={d.id} type="button" className="dc-seg__btn" title={d.hint} aria-pressed={demo === d.id} onClick={() => setParams({ demo: d.id }, { replace: true })}>{d.label}</button>)}
        </div>
      }>
      {load.state === 'loading' && <p className="dc-empty" role="status">Loading...</p>}
      {load.state === 'error' && <p className="dc-card dc-error" role="alert">Could not load the sources or the map: {load.error}</p>}
      {load.state === 'empty' && (
        <Callout tone="info" role="status" actions={<button type="button" className="dc-btn dc-btn--sm" onClick={showSample}>Show sample data</button>}>
          The knowledge base has no chunks yet, so there is nothing to map. Add data in Data sources, or look at sample data.
        </Callout>
      )}
      {load.state === 'ready' && <Demo demo={demo} data={load} />}
    </ModulePage>
  )
}

function Demo({ demo, data }: { demo: 'a' | 'b' | 'c'; data: Data }) {
  const { sources, map, origin } = data
  const points = map.points
  const rows = useMemo(() => sourceRows(sources, points), [sources, points])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [hover, setHover] = useState<string | null>(null)
  const [hits, setHits] = useState<HitRow[]>([])
  const hitIds = useMemo(() => new Set(hits.map((h) => h.id)), [hits])
  const highlight = useMemo(() => highlightIds({ points, rows, hover, selected, hitIds }), [points, rows, hover, selected, hitIds])
  const unlisted = unlistedCount(sources, points)
  const toggle = (id: string) => setSelected((s) => toggleId(s, id))
  const pickSourceName = (name: string) => { const r = rowOfSource(rows, name); if (r) toggle(r.id) }

  const items: SwatchItem[] = rows.map((r) => ({ id: r.id, label: r.name, tone: r.tone, tag: <StatusTag tone={STATUS_TONE[r.status]}>{r.status}</StatusTag>, meta: formatChunks(r.chunks) }))
  const list = (inline: boolean) => <SwatchList label="Sources" items={items} selected={selected} onToggle={toggle} onHover={setHover} inline={inline} />
  const details = <Details rows={rows.filter((r) => selected.has(r.id))} />
  const note = origin === 'sample' && <Callout compact tone="info" role="note">Sample data: the backend is offline, so nothing here is real.</Callout>
  const unlistedNote = unlisted > 0 && <Callout compact role="note">{formatChunks(unlisted)} on the map {unlisted === 1 ? 'comes' : 'come'} from a source that is not in the list.</Callout>
  const map_ = <MapView map={map} highlight={highlight} onPick={(id) => { const n = sourceOfPoint(points, id); if (n) pickSourceName(n) }} />
  const ask = <Ask origin={origin} points={points} hits={hits} onHits={setHits} onPickSource={pickSourceName} />

  return (
    <div className="sm-page">
      {note}
      {rows.length === 0 ? <p className="dc-empty">No sources yet. Add data in Data sources first.</p> : demo === 'a' ? (
        <TileGrid mode="spans">
          <Tile title="Sources" style={tileAt(1, 4, 2)}>{list(false)}{details}{unlistedNote}</Tile>
          <Tile title="Map" style={tileAt(5, 8)}>{map_}</Tile>
          <Tile title="Ask a question" style={tileAt(5, 8)}>{ask}</Tile>
        </TileGrid>
      ) : demo === 'b' ? (
        <TileGrid mode="spans">
          <Tile title="Map" style={tileAt(1, 12)}>{map_}</Tile>
          <Tile title="Sources" style={tileAt(1, 6)}>{list(true)}{details}{unlistedNote}</Tile>
          <Tile title="Ask a question" style={tileAt(7, 6)}>{ask}</Tile>
        </TileGrid>
      ) : (
        <TileGrid mode="spans">
          <Tile title="Ask a question">{ask}</Tile>
          {rows.map((r, i) => (
            <Tile key={r.id} title={r.name} actions={<StatusTag tone={STATUS_TONE[r.status]}>{r.status}</StatusTag>} style={tileAt(1 + (i % 3) * 4, 4)} className="sm-card">
              <MiniScatter label={`Where ${r.name} sits on the map`} points={points} highlight={pointIdsOf(points, new Set([r.name]))} tone={r.tone} />
              <p className="sm-card__meta">{formatChunks(r.chunks)}{hits.length > 0 && <> · {formatChunks(hits.filter((h) => h.source === r.name).length)} in the answer</>}</p>
              <Details rows={[r]} />
            </Tile>
          ))}
        </TileGrid>
      )}
    </div>
  )
}

function MapView({ map, highlight, onPick }: { map: VectorMap; highlight: ReadonlySet<string> | null; onPick: (pointId: string) => void }) {
  // duplicates are a different question (Vector map page), and `now: 0` keeps stale points in their source colour
  const plain = useMemo(() => ({ ...map, duplicates: [] }), [map])
  const grouping = useMemo(() => groupPoints(map.points, 'source'), [map])
  return <VectorCanvas map={plain} toneOf={grouping.toneOf} labelOf={grouping.labelOf} colourLabel="source" selected={null} onSelect={onPick} query={null} focusSeq={0} now={0} highlight={highlight} />
}

function Details({ rows }: { rows: SourceRow[] }) {
  if (rows.length === 0) return null
  return (
    <Fold title="Details" className="sm-details">
      {rows.map((r) => (
        <dl key={r.id} className="sm-meta" aria-label={r.name}>
          <dt>Source</dt><dd>{r.name}</dd>
          <dt>Documents</dt><dd>{r.documents}</dd>
          {r.failed > 0 && <><dt>Failed</dt><dd>{r.failed}</dd></>}
          <dt>Last indexed</dt><dd>{r.lastIndexed ?? '-'}</dd>
        </dl>
      ))}
    </Fold>
  )
}

function Ask({ origin, points, hits, onHits, onPickSource }: { origin: 'real' | 'sample'; points: VectorMap['points']; hits: HitRow[]; onHits: (h: HitRow[]) => void; onPickSource: (name: string) => void }) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<RetrievalMode>('hybrid')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    const q = text.trim()
    if (!q || running) return
    setRunning(true); setError('')
    try {
      onHits(origin === 'sample' ? mockSearch(q, points) : hitRowsOf(await searchRetrieval({ query: q, modes: [mode], k: 5 }), mode))
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setRunning(false) }
  }
  return (
    <>
      <form className="sm-ask" onSubmit={(e) => { void submit(e) }}>
        <input className="dc-input" aria-label="Question" placeholder="Ask a question to see which sources answer it" value={text} onChange={(e) => setText(e.target.value)} />
        <select className="dc-input sm-ask__mode" aria-label="Search mode" value={mode} onChange={(e) => setMode(e.target.value as RetrievalMode)}>
          {ALL_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={running || !text.trim()}>{running ? 'Searching...' : 'Search'}</button>
        {hits.length > 0 && <button type="button" className="dc-btn" onClick={() => onHits([])}>Clear</button>}
      </form>
      {origin === 'real' && <p className="dc-faint sm-ask__note">Runs a real search; semantic and hybrid embed the question.</p>}
      {error && <p className="dc-error" role="alert">Search failed: {error}</p>}
      {hits.length > 0 && (
        <ol className="sm-hits" aria-label="Hits">
          {hits.map((h) => (
            <li key={h.id}>
              <span className="sm-hits__rank">{h.rank}</span>
              <button type="button" className="dc-btn dc-btn--ghost" onClick={() => onPickSource(h.source)}>{h.source}</button>
              <span className="dc-faint">{h.score.toFixed(2)}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}
