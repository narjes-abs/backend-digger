import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { usePageContext } from '../../assistant/page-context'
import { getVectorMap } from '../../../../api/dev-real'
import type { VectorMap } from '../../../../api/dev-real'
import type { IngestRunRecord } from '../../../../api/dev-types'
import { applyIngestEvent, formatAgo, formatDateTime, newRunRecord } from '../../../../api/dev-logic'
import { ModulePage } from '../../components'
import { AddData } from './AddData'
import { FailedFilesCard } from './FailedFiles'
import { FeedsCard } from './FeedsCard'
import { IngestOrb, RunViewToggle } from './IngestOrb'
import type { RunView } from './IngestOrb'
import { RunPanel } from './RunPanel'
import { MapDiagram } from './map/MapDiagram'
import { filterMap } from './map/map-filter'
import { RANGE_OPTIONS, docsInRange, emptyText, parseRange, rangeLine, sourcesInRange } from './ingest-range'
import type { TimeRange } from './ingest-range'
import { duplicateDocs } from './map/duplicate-rule'
import { MAP_REFETCH_MS, NEW_RING_MS, changesChunks, newIds, refetchDue } from './map/map-live'
import type { DupDoc } from './map/duplicate-rule'
import { INGEST_TABS, parseIngestTab } from './ingest-tabs'
import type { IngestTabId } from './ingest-tabs'
import { getDocuments, getFeeds, getRuns, getSources, reindex, removeDocument, streamRunEvents, uploadFiles } from './ingest-api'
import { docIdsOfSource, filterDocs, LIVE_DOC_STATUSES, statusCounts, summarize, verdict } from './ingest-logic'
import type { DocFilter, LiveDocStatus, LiveDocument, LiveSource } from './ingest-logic'
import { ActionLink, Callout, ConfirmDialog, Fold, MetricRow, MetricTile, ScrollList, Segmented, TileGrid, tileAt } from '../../../../design-system'
import './ingest.css'

const STALE_DAYS = 7 // matches the backend default (STALE_DAYS)
const TONE: Record<LiveDocStatus, string> = { indexed: 'dc-tag--ok', stale: 'dc-tag--warn', failed: 'dc-tag--bad', indexing: '' }
const DOCS_PAGE = 50

type Pending =
  | { kind: 'remove'; doc: LiveDocument; dup?: DupDoc }
  | { kind: 'reindex'; label: string; ids?: string[]; docs: number; chunks: number; force: boolean }

const ago = (iso: string | null) => (iso ? formatAgo(iso, new Date()) : 'never')

/** The Data sources page on the real API: summary, sources, upload, live run, documents, failed files, feeds. */
export function LiveIngest() {
  const [sources, setSources] = useState<LiveSource[]>()
  const [docs, setDocs] = useState<LiveDocument[]>()
  const [loadError, setLoadError] = useState<string>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [run, setRun] = useState<IngestRunRecord | null>(null)
  const [running, setRunning] = useState(false)
  const [runView, setRunView] = useState<RunView>('animation')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [force, setForce] = useState(true)
  const [slow, setSlow] = useState(false) // slow motion in the re-index confirm (only waiting time between steps); not saved
  const [filter, setFilter] = useState<DocFilter>('all')
  const [query, setQuery] = useState('')
  const [feedsKey, setFeedsKey] = useState(0)
  const abort = useRef<AbortController | undefined>(undefined)
  const touched = useRef(false)
  const [params, setParams] = useSearchParams()
  const tab: IngestTabId = parseIngestTab(params.get('tab'))
  const focusParam = params.get('focus')
  const range: TimeRange = parseRange(params.get('range'))
  const [reveal, setReveal] = useState<string>() // run id the Feeds list should scroll to
  const onRevealed = useCallback(() => setReveal(undefined), [])
  const setRange = (r: TimeRange) => {
    const next = new URLSearchParams(params)
    if (r === 'all') next.delete('range')
    else next.set('range', r)
    setParams(next, { replace: true })
  }
  /** Run card link: the Documents tab with every feed shown (range All), scrolled to this run's block. */
  const seeInFeeds = (runId: string) => {
    const next = new URLSearchParams(params)
    next.set('tab', 'documents')
    next.delete('focus')
    next.delete('range')
    setParams(next, { replace: true })
    setReveal(runId)
  }
  const [vmap, setVmap] = useState<VectorMap | null>(null)
  const [mapError, setMapError] = useState<string>()
  const [mapKey, setMapKey] = useState(0)
  const needMap = tab === 'overview' // the map is fetched only while the Overview is shown
  const needMapRef = useRef(needMap)
  needMapRef.current = needMap
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(new Set())
  const [newCount, setNewCount] = useState(0)
  const runningRef = useRef(false)
  const prevMap = useRef<VectorMap | null>(null)
  const mapSeq = useRef(0)
  const lastMapAt = useRef<number | null>(null)
  const mapTimer = useRef<number | undefined>(undefined)
  const mapTimerActive = useRef(false)
  const ringTimer = useRef<number | undefined>(undefined)
  const goTab = (id: IngestTabId) => {
    const next = new URLSearchParams(params)
    next.set('tab', id)
    next.delete('focus')
    setParams(next, { replace: true })
  }
  const clearFocus = useCallback(() => {
    if (!params.has('focus')) return
    const next = new URLSearchParams(params)
    next.delete('focus')
    setParams(next, { replace: true })
  }, [params, setParams])
  /** Fetch the map; chunks that were not in the previous map are ringed for a few seconds and counted while a run is going. */
  const loadMap = useCallback(() => {
    const seq = ++mapSeq.current
    lastMapAt.current = Date.now()
    return getVectorMap().then(
      (m) => {
        if (seq !== mapSeq.current) return
        const added = newIds(prevMap.current?.points, m.points)
        prevMap.current = m
        setVmap(m)
        setMapError(undefined)
        if (added.length) {
          if (runningRef.current) setNewCount((c) => c + added.length)
          setFreshIds((cur) => new Set([...cur, ...added]))
          window.clearTimeout(ringTimer.current)
          ringTimer.current = window.setTimeout(() => setFreshIds(new Set()), NEW_RING_MS)
        }
      },
      (e: unknown) => { if (seq === mapSeq.current) setMapError(e instanceof Error ? e.message : 'Could not load the map.') },
    )
  }, [])
  const loadMapRef = useRef(loadMap)
  loadMapRef.current = loadMap
  useEffect(() => {
    if (needMap) void loadMap()
  }, [needMap, mapKey, loadMap])
  useEffect(() => () => { window.clearTimeout(mapTimer.current); window.clearTimeout(ringTimer.current) }, [])
  /** While a run is going: refetch on events that change the chunk count, at most once per MAP_REFETCH_MS (a skipped one is retried when the gap is over). */
  const mapOnEvent = useCallback(() => {
    if (!needMapRef.current) return
    const now = Date.now()
    if (refetchDue(lastMapAt.current, now)) { window.clearTimeout(mapTimer.current); void loadMapRef.current(); return }
    if (mapTimer.current === undefined || !mapTimerActive.current) {
      mapTimerActive.current = true
      mapTimer.current = window.setTimeout(() => { mapTimerActive.current = false; if (needMapRef.current) void loadMapRef.current() }, MAP_REFETCH_MS - (now - (lastMapAt.current ?? 0)))
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([getSources(), getDocuments()])
      setSources(s)
      setDocs(d)
      setLoadError(undefined)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the data sources.')
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => () => { abort.current?.abort() }, [])

  /** Follow runs one after another, folding their events into one run record (a reindex of several sources makes several runs). */
  const follow = useCallback(async (runIds: string[], initial: IngestRunRecord) => {
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    touched.current = true
    let rec = initial
    setRun(rec)
    setRunning(true)
    runningRef.current = true
    setNewCount(0)
    setError(undefined)
    try {
      for (const id of runIds) {
        for await (const ev of streamRunEvents(id, ac.signal)) {
          rec = applyIngestEvent(rec, ev)
          setRun(rec)
          if (changesChunks(ev)) mapOnEvent()
        }
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The run stopped unexpectedly.')
    } finally {
      if (abort.current === ac) {
        setRunning(false)
        runningRef.current = false
        window.clearTimeout(mapTimer.current)
        mapTimerActive.current = false
        if (needMapRef.current) void loadMapRef.current() // one final refetch when the run ends
        void refresh()
        setFeedsKey((k) => k + 1)
      }
    }
  }, [refresh, mapOnEvent])

  // after a reload, show the latest run again (the backend replays it from its records)
  useEffect(() => {
    let cancelled = false
    getRuns().then((runs) => {
      const last = runs[0]
      if (!cancelled && last && !touched.current) void follow([last.run_id], newRunRecord(last.run_id, last.started_at, []))
    }, () => undefined)
    return () => { cancelled = true }
  }, [follow])

  async function startUpload(files: File[], slow: boolean) {
    setNotice(undefined)
    setError(undefined)
    try {
      const { run_id, files: names } = await uploadFiles(files, slow)
      void follow([run_id], newRunRecord(run_id, new Date().toISOString(), names))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The upload failed.')
    }
  }

  async function startReindex(body: { doc_ids?: string[]; files?: string[]; force?: boolean; slow?: boolean }, existing?: IngestRunRecord | null) {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const res = await reindex(body)
      if (res.skipped.length) setNotice(`Skipped ${res.skipped.length}: ${res.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}`)
      void follow(res.run_ids, existing ?? newRunRecord(res.run_id, new Date().toISOString(), res.files))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Re-index failed.')
    } finally {
      setBusy(false)
    }
  }

  async function confirm() {
    const p = pending
    setPending(undefined)
    if (!p) return
    if (p.kind === 'reindex') { void startReindex({ doc_ids: p.ids, force, slow }); return }
    setBusy(true)
    setError(undefined)
    try {
      await removeDocument(p.doc.id)
      setNotice(`Removed ${p.doc.name}. The original file is kept.`)
      await refresh()
      if (p.dup) setMapKey((k) => k + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the document.')
    } finally {
      setBusy(false)
    }
  }

  function askReindex(label: string, list: LiveDocument[], ids: string[] | undefined, defaultForce: boolean) {
    setForce(defaultForce)
    setSlow(false)
    setPending({ kind: 'reindex', label, ids, docs: list.length, chunks: list.reduce((n, d) => n + d.chunks, 0), force: defaultForce })
  }

  const locked = running
  const all = docs ?? []
  // the page-level time range (last indexed) decides what the summary, sources, documents, feeds, failures and map show
  const now = useMemo(() => Date.now(), [range, docs, vmap]) // eslint-disable-line react-hooks/exhaustive-deps
  const scoped = useMemo(() => docsInRange(all, range, now), [all, range, now])
  const scopedSources = useMemo(() => sourcesInRange(sources ?? [], scoped, range), [sources, scoped, range])
  const summary = summarize(scopedSources, scoped)
  const v = range !== 'all' && summary.documents === 0 ? { tone: 'warn' as const, text: 'Nothing in this range.' } : verdict(summary, STALE_DAYS)
  const counts = statusCounts(scoped)
  const rows = filterDocs(scoped, filter, query)
  const dupDocs = useMemo(() => (vmap && docs ? duplicateDocs(vmap.points, vmap.duplicates, docs) : []), [vmap, docs])
  const nearDups = vmap ? filterMap(vmap, range, now).duplicates.length : undefined
  function askRemoveDuplicate(d: DupDoc) {
    const doc = all.find((x) => x.id === d.docId)
    if (doc) setPending({ kind: 'remove', doc, dup: d })
  }

  usePageContext({
    tab,
    title: 'Data sources',
    context: {
      sources: sources?.length,
      documents: docs?.length,
      failing_files: (docs ?? []).filter((d) => d.status === 'failed').slice(0, 8).map((d) => ({ file: d.name, source: d.source, error: d.error })),
      stale_documents: (docs ?? []).filter((d) => d.status === 'stale').length,
      running,
      filter: filter === 'all' ? undefined : filter,
      time_range: range === 'all' ? undefined : range,
      load_error: loadError,
    },
  })

  return (
    <ModulePage title="Data sources & ingest" subtitle="What the knowledge base is built from, and how a run is going."
      actions={<span className="ingest-range"><span className="ingest-range__name">Added</span><Segmented label="Time range" data-assist-id="ingest-range" options={RANGE_OPTIONS} value={range} onChange={setRange} /></span>}>
      {range !== 'all' && (
        <p className="dc-muted ingest-rangeline" role="status">{rangeLine(range, scoped.length, all.length)} <ActionLink onClick={() => setRange('all')}>Show all</ActionLink></p>
      )}
      {error && <p className="dc-card dc-error" role="alert">{error}</p>}
      {notice && <p className="dc-card dc-muted" role="status">{notice}</p>}
      {loadError && <p className="dc-card dc-error" role="alert">Could not load: {loadError} <button type="button" className="dc-btn dc-btn--sm" onClick={() => void refresh()}>Retry</button></p>}

      <div className="dc-tabs" role="tablist" aria-label="Data sources sections">
        {INGEST_TABS.map((t, i) => (
          <button key={t.id} type="button" role="tab" id={`ingest-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="ingest-panel" tabIndex={tab === t.id ? 0 : -1} className="dc-tab" onClick={() => goTab(t.id)}
            onKeyDown={(e) => {
              const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              if (!d) return
              e.preventDefault()
              const next = INGEST_TABS[(i + d + INGEST_TABS.length) % INGEST_TABS.length].id
              goTab(next)
              requestAnimationFrame(() => document.getElementById(`ingest-tab-${next}`)?.focus())
            }}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id="ingest-panel" aria-labelledby={`ingest-tab-${tab}`}>
      {tab === 'overview' && (
      <TileGrid mode="spans">
      <section className="dc-section" data-assist-id="ingest-summary" aria-labelledby="ingest-h-summary">
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-summary">Summary</h2></div>
          {docs === undefined ? <p className="dc-empty" role="status">Loading...</p> : (
            <>
              <Callout tone={v.tone} role="status" className="ingest-verdict">{v.text}</Callout>
              <MetricRow>
                <MetricTile label="Documents" value={summary.documents} />
                <MetricTile label="Chunks" value={summary.chunks} />
                <MetricTile label="Sources" value={summary.sources} />
                <MetricTile label={`Stale (over ${STALE_DAYS} days)`} value={summary.stale} />
                <MetricTile label="Failing" value={summary.failing} data-assist-id="ingest-kpi-failing" />
                <MetricTile label="Near-duplicates" value={nearDups ?? '-'} hint="cosine ≥ 0.97" tone={nearDups ? 'warn' : undefined} data-assist-id="ingest-kpi-near-duplicates" />
              </MetricRow>
            </>
          )}
        </div>
      </section>

      <section className="dc-section" aria-label="Map of chunks">
        {mapError && !vmap ? (
          <p className="dc-card dc-error" role="alert">Could not load the map: {mapError} <button type="button" className="dc-btn dc-btn--sm" onClick={() => setMapKey((k) => k + 1)}>Retry</button></p>
        ) : !vmap ? <p className="dc-card dc-empty" role="status">Loading...</p> : vmap.points.length === 0 ? <p className="dc-card dc-empty">No chunks yet. Add data below.</p> : (
          <MapDiagram map={vmap} dupDocs={dupDocs} busy={busy || locked} onRemoveDuplicate={askRemoveDuplicate} focus={focusParam} onSelectUser={clearFocus} running={running} freshIds={freshIds} newCount={newCount} range={range} />
        )}
      </section>

      <section className="dc-section" data-assist-id="ingest-run" aria-labelledby="ingest-h-run">
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-run">Run progress</h2>
            {run && (
              <span className="dc-muted ingest-lastrun">Last run · {formatDateTime(run.started_at)}
                <> <ActionLink onClick={() => seeInFeeds(run.run_id)}>See in Feeds</ActionLink></>
              </span>
            )}
            <RunViewToggle view={runView} onChange={setRunView} /></div>
          {runView === 'animation' ? <IngestOrb run={run} running={running} /> : <RunPanel run={run} busy={locked || busy} onRetry={(file) => void startReindex({ files: [file], force: true }, run)} />}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-add-data" aria-labelledby="ingest-h-add" style={tileAt(1, 6)}>
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-add">Add data</h2></div>
          <AddData busy={running} onStart={() => undefined} onDemo={() => undefined} onAddUrl={() => Promise.resolve()} onStartFiles={(f, slowMode) => void startUpload(f, slowMode)} />
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-sources" aria-labelledby="ingest-h-sources" style={tileAt(7, 6)}>
        <div className="dc-card">
          <div className="dc-card__head">
            <h2 className="dc-card__title" id="ingest-h-sources">Sources</h2>
            {all.length > 0 && <button type="button" className="dc-btn dc-btn--sm" disabled={busy || locked} onClick={() => askReindex('all documents', all, undefined, false)}>Re-index all</button>}
          </div>
          {sources === undefined ? <p className="dc-empty" role="status">Loading...</p> : scopedSources.length === 0 ? <p className="dc-empty">{emptyText(range, 'No sources yet. Add data on the left.')}</p> : (
            <Fold title={`Per source (${scopedSources.length})`} open={scopedSources.length > 1} strong>
            <ScrollList label="Sources" height={260} rows={scopedSources} rowKey={(x) => x.id}
              columns={[
                { key: 'name', header: 'Name', cell: (x) => <span className="ingest-name">{x.name}</span> },
                { key: 'docs', header: 'Documents', cell: (x) => <>{x.documents}{x.failed > 0 && <span className="ingest-sub">{x.failed} failing</span>}{x.stale_docs > 0 && <span className="ingest-sub">{x.stale_docs} stale</span>}</> },
                { key: 'chunks', header: 'Chunks', cell: (x) => x.chunks },
                { key: 'indexed', header: 'Last indexed', cell: (x) => ago(x.last_indexed) },
                { key: 'status', header: 'Status', cell: (x) => <span className={`dc-tag ${TONE[x.status]}`}>{x.status}</span> },
              ]}
              actions={(x) => (
                <ActionLink disabled={busy || locked} aria-label={`Re-index ${x.name}`}
                  onClick={() => askReindex(x.name, all.filter((d) => d.source_id === x.id), docIdsOfSource(all, x.id), true)}>Re-index</ActionLink>
              )} />
            </Fold>
          )}
        </div>
      </section>

      </TileGrid>
      )}

      {tab === 'documents' && (
      <TileGrid mode="spans">
      <section className="dc-section" data-assist-id="ingest-documents" aria-labelledby="ingest-h-docs">
        <div className="dc-card">
          <div className="dc-card__head">
            <h2 className="dc-card__title" id="ingest-h-docs">Documents</h2>
            <div className="dc-row">
              <label className="ingest-filter">Search
                <input className="dc-input" type="search" value={query} onChange={(e) => { setQuery(e.target.value) }} placeholder="File name" />
              </label>
              <label className="ingest-filter">Status
                <select className="dc-input" data-assist-id="ingest-doc-filter" value={filter} onChange={(e) => { setFilter(e.target.value as DocFilter) }}>
                  <option value="all">All ({counts.all})</option>
                  {LIVE_DOC_STATUSES.map((s) => <option key={s} value={s}>{s} ({counts[s]})</option>)}
                </select>
              </label>
            </div>
          </div>
          {docs === undefined ? <p className="dc-empty" role="status">Loading...</p> : scoped.length === 0 ? <p className="dc-empty">{emptyText(range, 'No documents yet. Add data above.')}</p> : rows.length === 0 ? <p className="dc-empty">No document matches the filter.</p> : (
            <ScrollList label="Documents" page={DOCS_PAGE} rows={rows} rowKey={(d) => d.id} resetKey={`${query}|${filter}|${range}`}
              columns={[
                { key: 'name', header: 'Name', cell: (d) => <><span className="ingest-name">{d.name}</span>{d.error && <span className="ingest-sub">{d.error}</span>}</> },
                { key: 'source', header: 'Source', cell: (d) => d.source },
                { key: 'chunks', header: 'Chunks', cell: (d) => d.chunks },
                { key: 'status', header: 'Status', cell: (d) => <span className={`dc-tag ${TONE[d.status]}`}>{d.status}</span> },
                { key: 'updated', header: 'Last update', cell: (d) => ago(d.updated_at) },
              ]}
              actions={(d) => (<>
                <ActionLink disabled={busy || locked} aria-label={`Re-index ${d.name}`} onClick={() => askReindex(d.name, [d], [d.id], true)}>Re-index</ActionLink>
                <ActionLink tone="bad" disabled={busy || locked} aria-label={`Remove ${d.name}`} onClick={() => setPending({ kind: 'remove', doc: d })}>Remove</ActionLink>
              </>)} />
          )}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-feeds" aria-labelledby="ingest-h-feeds">
        <FeedsCard key={feedsKey} fetchFeeds={getFeeds} title="Feeds (one per run)" headingId="ingest-h-feeds" range={range} reveal={reveal} onRevealed={onRevealed} />
      </section>
      </TileGrid>
      )}

      {tab === 'failures' && (
      <TileGrid mode="spans">
      <section className="dc-section" data-assist-id="ingest-failed-files" aria-labelledby="ingest-h-failed">
        <FailedFilesCard range={range} />
      </section>
      </TileGrid>
      )}
      </div>
      <ConfirmDialog
        open={!!pending}
        title={pending?.kind === 'remove' ? (pending.dup ? 'Remove this duplicate?' : 'Remove this document?') : 'Re-index?'}
        danger={pending?.kind === 'remove'}
        confirmLabel={pending?.kind === 'remove' ? (pending.dup ? 'Remove duplicate' : 'Remove') : 'Re-index'}
        onCancel={() => setPending(undefined)}
        onConfirm={() => void confirm()}
      >
        {pending?.kind === 'remove' && pending.dup && <>This removes <strong>{pending.doc.name}</strong> ({pending.doc.chunks} chunks) because {Math.round(pending.dup.dupShare * 100)}% of its chunks are near-identical to chunks of <strong>{pending.dup.of}</strong>. It is removed from the vector store and the keyword index. The original file is kept.</>}
        {pending?.kind === 'remove' && !pending.dup && <>This removes <strong>{pending.doc.name}</strong> ({pending.doc.chunks} chunks) from the vector store and the keyword index. The original file is kept.</>}
        {pending?.kind === 'reindex' && (
          <>
            <p>Re-index <strong>{pending.label}</strong> ({pending.docs} {pending.docs === 1 ? 'document' : 'documents'}, {pending.chunks} chunks) from the kept originals. Embedding calls cost money.</p>
            <label className="ingest-filter"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Re-embed even if the file is unchanged</label>
            <label className="ingest-filter" data-assist-id="ingest-slow-motion"><input type="checkbox" checked={slow} onChange={(e) => setSlow(e.target.checked)} /> Slow motion (so you can watch the run)</label>
            <p className="dc-muted">Only adds waiting time between steps, no extra cost.</p>
          </>
        )}
      </ConfirmDialog>
    </ModulePage>
  )
}
