import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { usePageContext } from '../../assistant/page-context'
import type { IngestRunRecord } from '../../../../api/dev-types'
import { formatAgo, formatDateTime, newRunRecord } from '../../../../api/dev-logic'
import { ModulePage } from '../../components'
import { AddData } from './AddData'
import { FailedFilesCard } from './FailedFiles'
import { FeedsCard } from './FeedsCard'
import { IngestOrb, RunViewToggle } from './IngestOrb'
import type { RunView } from './IngestOrb'
import { RunPanel } from './RunPanel'
import { MapDiagram } from './map/MapDiagram'
import { MergeDialog } from './MergeDialog'
import { ApplyDialog } from './ApplyDialog'
import { RemoveSourceDialog } from './RemoveSourceDialog'
import { RemovalStatus } from './RemovalStatus'
import { useFolderRemoval } from './use-folder-removal'
import { useDedupeJob } from './useDedupeJob'
import type { ApplyReady, ChunkOp } from './ApplyDialog'
import { buildApplyPlan } from './map/dup-list'
import type { DocRef } from './map/dup-list'
import { filterMap } from './map/map-filter'
import { RANGE_OPTIONS, docsInRange, emptyText, parseRange, rangeLine, sourcesInRange } from './ingest-range'
import type { TimeRange } from './ingest-range'
import { duplicateDocs, uniqueChunks } from './map/duplicate-rule'
import { CHUNK_BATCH, chunkDups, chunkPlan } from './map/chunk-dups'
import { visibleDuplicates } from './map/duplicate-rows'
import type { ChunkDup } from './map/chunk-dups'
import type { DupDoc } from './map/duplicate-rule'
import { INGEST_TABS, parseIngestTab } from './ingest-tabs'
import type { IngestTabId } from './ingest-tabs'
import type { ChunkFlag, MergeCounts } from '../../../../api/ingest-api'
import { deleteFlag, getDocuments, getFeeds, getFlags, getRuns, getSources, previewChunkDedupe, previewMerge, releaseFlag, reindex, removeDocument, uploadFiles } from '../../../../api/ingest-api'
import { useRunFollower } from './run-follower'
import { docIdsOfSource, filterDocs, LIVE_DOC_STATUSES, statusCounts, summarize, verdict, STALE_DAYS } from './ingest-logic'
import type { DocFilter } from './ingest-logic'
import type { LiveDocStatus, LiveDocument, LiveSource } from '../../../../api/ingest-types'
import { ActionLink, Callout, ConfirmDialog, Fold, JobProgress, MetricRow, MetricTile, ScrollList, Segmented, TileGrid, tileAt } from '../../../../design-system'
import { useModuleActive, useOnActivate } from '../../keep-alive'
import { notifyDataChanged } from '../../data-changed'
import './ingest.css'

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
  const [runView, setRunView] = useState<RunView>('animation')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [apply, setApply] = useState<ApplyReady>()
  const [merge, setMerge] = useState<{ a: LiveDocument; b: LiveDocument }>()
  const [force, setForce] = useState(true)
  const [slow, setSlow] = useState(false) // slow motion in the re-index confirm (only waiting time between steps); not saved
  const [filter, setFilter] = useState<DocFilter>('all')
  const [query, setQuery] = useState('')
  const [feedsKey, setFeedsKey] = useState(0)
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
  const shown = useModuleActive()
  const needMap = tab === 'overview' && shown // the map is fetched only while the Overview is shown
  const [{ run, running, map: vmap, mapError, freshIds, newCount }, follower] = useRunFollower(needMap)
  // chunks the safety scan flagged (read only), only while the map is shown, again after each run
  const [flags, setFlags] = useState<ChunkFlag[]>([])
  useEffect(() => {
    if (!needMap) return
    let cancelled = false
    getFlags().then((f) => { if (!cancelled) setFlags(f) }, () => undefined)
    return () => { cancelled = true }
  }, [needMap, feedsKey])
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
  useOnActivate(() => { void refresh() })

  // the duplicates job runs on the backend; the page follows it: documents reload while it goes on, everything when it ends
  const dedupe = useDedupeJob({
    onProgress: () => { void refresh() },
    onFinished: () => { void refresh(); follower.reloadMap(); setFeedsKey((k) => k + 1); notifyDataChanged() },
  })

  /** Follow runs (see RunFollower); when the followed run ends, reload the lists and the feeds. */
  const follow = useCallback(async (runIds: string[], initial: IngestRunRecord) => {
    setError(undefined)
    const { current, error: runError } = await follower.follow(runIds, initial)
    if (runError) setError(runError)
    if (current) {
      void refresh()
      setFeedsKey((k) => k + 1)
      notifyDataChanged()
    }
  }, [follower, refresh])
  const removal = useFolderRemoval(() => { void refresh(); follower.reloadMap(); setFeedsKey((k) => k + 1); notifyDataChanged() })

  // after a reload, show the latest run again (the backend replays it from its records)
  useEffect(() => {
    let cancelled = false
    getRuns().then((runs) => {
      const last = runs[0]
      if (!cancelled && last && !follower.hasFollowed) void follow([last.run_id], newRunRecord(last.run_id, last.started_at, []))
    }, () => undefined)
    return () => { cancelled = true }
  }, [follow, follower])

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

  async function actOnFlags(action: 'release' | 'delete', rows: ChunkFlag[]) {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    let done = 0
    try {
      for (const f of rows) { await (action === 'release' ? releaseFlag(f) : deleteFlag(f)); done += 1 }
      setNotice(`${action === 'release' ? 'Released' : 'Deleted'} ${done} flagged chunk${done === 1 ? '' : 's'}.`)
    } catch (e) {
      setError(`${e instanceof Error ? e.message : 'The action failed.'}${done ? ` (${done} of ${rows.length} done before it stopped.)` : ''}`)
    } finally {
      setBusy(false)
      void refresh(); follower.reloadMap(); setFeedsKey((k) => k + 1); notifyDataChanged()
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
      follower.reloadMap()
      setFeedsKey((k) => k + 1)
      notifyDataChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the document.')
    } finally {
      setBusy(false)
    }
  }

  /** Plan the ticked rows, fetch the dry run of every merge and chunk batch, then open the confirmation (the list shows "Checking…" meanwhile). */
  async function askApply(rows: DupDoc[], chunks: ChunkDup[]) {
    const plan = buildApplyPlan(rows, docRef)
    const previews: Record<string, MergeCounts> = {}
    const previewErrors: Record<string, string> = {}
    const cp = chunkPlan(chunks)
    const chunkOps: ChunkOp[] = []
    await Promise.all([
      ...plan.actions.map(async (a) => {
        if (a.kind !== 'merge') return
        try { previews[a.drop.id] = await previewMerge(a.keep.id, a.drop.id) } catch (e) { previewErrors[a.drop.id] = e instanceof Error ? e.message : 'preview failed' }
      }),
      ...(['remove', 'merge'] as const).flatMap((action) => {
        const list = action === 'remove' ? cp.remove : cp.merge
        return Array.from({ length: Math.ceil(list.length / CHUNK_BATCH) }, (_, i) => list.slice(i * CHUNK_BATCH, (i + 1) * CHUNK_BATCH).map((c) => ({ keep_id: c.keepId, drop_id: c.dropId }))).map(async (pairs) => {
          try { chunkOps.push({ action, pairs, expected: (await previewChunkDedupe(action, pairs)).chunks_removed }) } catch (e) { chunkOps.push({ action, pairs, expected: 0, error: e instanceof Error ? e.message : 'preview failed' }) }
        })
      }),
    ])
    setApply({ plan, previews, previewErrors, chunkOps })
  }

  function askMerge(d: DupDoc) {
    const a = all.find((x) => x.id === d.docId), b = all.find((x) => x.id === d.ofId)
    if (a && b) setMerge({ a, b })
  }

  function askReindex(label: string, list: LiveDocument[], ids: string[] | undefined, defaultForce: boolean) {
    setForce(defaultForce)
    setSlow(false)
    setPending({ kind: 'reindex', label, ids, docs: list.length, chunks: list.reduce((n, d) => n + d.chunks, 0), force: defaultForce })
  }

  // a duplicates job and a folder removal both delete documents and chunks: while either runs the other (and re-indexing) waits
  const locked = running || dedupe.active || removal.busy
  const lockReason = dedupe.active ? 'A duplicates job is running.' : removal.busy ? `A removal is running (${removal.folder}).` : undefined
  const all = docs ?? []
  // the page-level time range (last indexed) decides what the summary, sources, documents, feeds, failures and map show
  const now = useMemo(() => Date.now(), [range, docs, vmap]) // eslint-disable-line react-hooks/exhaustive-deps
  const scoped = useMemo(() => docsInRange(all, range, now), [all, range, now])
  const scopedSources = useMemo(() => sourcesInRange(sources ?? [], scoped, range), [sources, scoped, range])
  const summary = summarize(scopedSources, scoped)
  const v = range !== 'all' && summary.documents === 0 ? { tone: 'warn' as const, text: 'Nothing in this range.' } : verdict(summary)
  const counts = statusCounts(scoped)
  const rows = filterDocs(scoped, filter, query)
  const docRef = useCallback((id: string): DocRef | undefined => { const x = (docs ?? []).find((d) => d.id === id); return x && { id: x.id, name: x.name, chunks: x.chunks } }, [docs])
  const dupDocs = useMemo(() => (vmap && docs ? duplicateDocs(vmap.points, vmap.duplicates, docs) : []), [vmap, docs])
  const failedSources = useMemo(() => new Set((docs ?? []).filter((d) => d.status === 'failed').map((d) => d.name)), [docs])
  // one set of rows for the overview tile and the Duplicates list (same map, same time range, same removed rows), so their numbers are one number
  const chunkRows = useMemo(() => (vmap ? chunkDups(filterMap(vmap, range, now), dupDocs) : []), [vmap, range, now, dupDocs])
  const dupRows = useMemo(() => visibleDuplicates(dupDocs, chunkRows, dedupe.removedDocIds, dedupe.removedChunkIds), [dupDocs, chunkRows, dedupe.removedDocIds, dedupe.removedChunkIds])
  const nearDups = vmap ? dupRows.total : undefined
  function askRemoveDuplicate(d: DupDoc) {
    const doc = all.find((x) => x.id === d.docId)
    if (doc) setPending({ kind: 'remove', doc, dup: d })
  }

  const dedupeBox = dedupe.job && (
    <JobProgress title="Removing duplicates" state={dedupe.job.state} total={dedupe.job.total} done={dedupe.job.done} failed={dedupe.job.failed} left={dedupe.job.left} failures={dedupe.job.failures}
      actions={dedupe.active ? undefined : <ActionLink onClick={dedupe.dismiss}>Dismiss</ActionLink>} />
  )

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
      {dedupe.error && <p className="dc-card dc-error" role="alert">{dedupe.error}</p>}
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
                <MetricTile label="Duplicate pairs to clean up" value={nearDups ?? '-'} hint={`${dupRows.docs.length} document${dupRows.docs.length === 1 ? '' : 's'} + ${dupRows.chunks.length} extra chunk cop${dupRows.chunks.length === 1 ? 'y' : 'ies'}. They come from duplicate pairs of chunks (cosine ≥ 0.97, in different documents): one chunk of each pair stays, so the pink chip counts both. The same number as the Duplicates list below.`} tone={nearDups ? 'warn' : undefined} data-assist-id="ingest-kpi-near-duplicates" />
              </MetricRow>
            </>
          )}
        </div>
      </section>

      <section className="dc-section" aria-label="Map of chunks">
        {removal.folder && !removal.open && <RemovalStatus folder={removal.folder} phase={removal.phase} jobView={removal.jobView} onShow={removal.reopen} onDismiss={removal.dismiss} />}
        {mapError && !vmap ? (
          <p className="dc-card dc-error" role="alert">Could not load the map: {mapError} <button type="button" className="dc-btn dc-btn--sm" onClick={() => follower.reloadMap()}>Retry</button></p>
        ) : !vmap ? <p className="dc-card dc-empty" role="status">Loading...</p> : vmap.points.length === 0 ? <p className="dc-card dc-empty">No chunks yet. Add data below.</p> : (
          <MapDiagram map={vmap} dupDocs={dupDocs} chunkRows={chunkRows} busy={busy || locked} busyReason={lockReason} removedDocIds={dedupe.removedDocIds} removedChunkIds={dedupe.removedChunkIds} progress={dedupeBox} onRemoveDuplicate={askRemoveDuplicate} docRef={docRef} onApply={askApply} onMerge={askMerge} focus={focusParam} onSelectUser={clearFocus} running={running} freshIds={freshIds} newCount={newCount} range={range} failedSources={failedSources} flags={flags} onFlagAct={actOnFlags} onRemoveSource={removal.begin} removeSourceDisabled={lockReason ? `${lockReason} Wait until it has finished.` : undefined} />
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
                <ActionLink tone="bad" disabled={busy || locked || d.status === 'indexing'} aria-label={`Remove ${d.name}`} onClick={() => setPending({ kind: 'remove', doc: d })}>Remove</ActionLink>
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
      {merge && <MergeDialog a={merge.a} b={merge.b} onClose={() => setMerge(undefined)} onDone={(m) => { setMerge(undefined); setNotice(m); void refresh(); follower.reloadMap(); setFeedsKey((k) => k + 1); notifyDataChanged() }} />}
      {apply && <ApplyDialog {...apply} onClose={() => setApply(undefined)} onStart={dedupe.start} />}
      {removal.folder && removal.open && <RemoveSourceDialog folder={removal.folder} phase={removal.phase} jobView={removal.jobView} attempt={removal.attempt} onStart={removal.start} onAgain={removal.again} onClose={removal.close} />}
      <ConfirmDialog
        open={!!pending}
        title={pending?.kind === 'remove' ? (pending.dup ? 'Remove this duplicate?' : 'Remove this document?') : 'Re-index?'}
        danger={pending?.kind === 'remove'}
        confirmLabel={pending?.kind === 'remove' ? (pending.dup ? 'Remove duplicate' : 'Remove') : 'Re-index'}
        onCancel={() => setPending(undefined)}
        onConfirm={() => void confirm()}
      >
        {pending?.kind === 'remove' && pending.dup && <>This removes <strong>{pending.doc.name}</strong> ({pending.doc.chunks} chunks) because {Math.round(pending.dup.dupShare * 100)}% of its chunks are near-identical to chunks of <strong>{pending.dup.of}</strong>. {uniqueChunks(pending.dup) > 0 && <> <strong>{uniqueChunks(pending.dup)} of {pending.doc.chunks} chunks are unique</strong> and will be lost.</>} It is removed from the vector store and the keyword index. The original file is kept.</>}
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
