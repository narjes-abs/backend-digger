import { useCallback, useEffect, useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { IngestRunRecord } from '../../../../api/dev-types'
import { applyIngestEvent, formatAgo, newRunRecord } from '../../../../api/dev-logic'
import { ConfirmDialog, ModulePage, ScrollList, useShown } from '../../components'
import { AddData } from './AddData'
import { FailedFilesCard } from './FailedFiles'
import { FeedsCard } from './FeedsCard'
import { IngestOrb, RunViewToggle } from './IngestOrb'
import type { RunView } from './IngestOrb'
import { RunPanel } from './RunPanel'
import { getDocuments, getFeeds, getRuns, getSources, reindex, removeDocument, streamRunEvents, uploadFiles } from './ingest-api'
import { docIdsOfSource, filterDocs, LIVE_DOC_STATUSES, statusCounts, summarize, verdict } from './ingest-logic'
import type { DocFilter, LiveDocStatus, LiveDocument, LiveSource } from './ingest-logic'
import { TileGrid, tileAt } from '../../../../design-system'
import './ingest.css'

const STALE_DAYS = 7 // matches the backend default (STALE_DAYS)
const TONE: Record<LiveDocStatus, string> = { indexed: 'dc-tag--ok', stale: 'dc-tag--warn', failed: 'dc-tag--bad', indexing: '' }
const DOCS_PAGE = 50

type Pending =
  | { kind: 'remove'; doc: LiveDocument }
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
  const [filter, setFilter] = useState<DocFilter>('all')
  const [query, setQuery] = useState('')
  const [feedsKey, setFeedsKey] = useState(0)
  const abort = useRef<AbortController | undefined>(undefined)
  const touched = useRef(false)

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
  useEffect(() => () => abort.current?.abort(), [])

  /** Follow runs one after another, folding their events into one run record (a reindex of several sources makes several runs). */
  const follow = useCallback(async (runIds: string[], initial: IngestRunRecord) => {
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    touched.current = true
    let rec = initial
    setRun(rec)
    setRunning(true)
    setError(undefined)
    try {
      for (const id of runIds) {
        for await (const ev of streamRunEvents(id, ac.signal)) {
          rec = applyIngestEvent(rec, ev)
          setRun(rec)
        }
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The run stopped unexpectedly.')
    } finally {
      if (abort.current === ac) {
        setRunning(false)
        void refresh()
        setFeedsKey((k) => k + 1)
      }
    }
  }, [refresh])

  // after a reload, show the latest run again (the backend replays it from its records)
  useEffect(() => {
    let cancelled = false
    getRuns().then((runs) => {
      const last = runs[0]
      if (!cancelled && last && !touched.current) void follow([last.run_id], newRunRecord(last.run_id, last.started_at, []))
    }, () => undefined)
    return () => { cancelled = true }
  }, [follow])

  async function startUpload(files: File[]) {
    setNotice(undefined)
    setError(undefined)
    try {
      const { run_id, files: names } = await uploadFiles(files)
      void follow([run_id], newRunRecord(run_id, new Date().toISOString(), names))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The upload failed.')
    }
  }

  async function startReindex(body: { doc_ids?: string[]; files?: string[]; force?: boolean }, existing?: IngestRunRecord | null) {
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
    if (p.kind === 'reindex') { void startReindex({ doc_ids: p.ids, force }); return }
    setBusy(true)
    setError(undefined)
    try {
      await removeDocument(p.doc.id)
      setNotice(`Removed ${p.doc.name}. The original file is kept.`)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the document.')
    } finally {
      setBusy(false)
    }
  }

  function askReindex(label: string, list: LiveDocument[], ids: string[] | undefined, defaultForce: boolean) {
    setForce(defaultForce)
    setPending({ kind: 'reindex', label, ids, docs: list.length, chunks: list.reduce((n, d) => n + d.chunks, 0), force: defaultForce })
  }

  const all = docs ?? []
  const summary = summarize(sources ?? [], all)
  const v = verdict(summary, STALE_DAYS)
  const counts = statusCounts(all)
  const rows = filterDocs(all, filter, query)
  const { shown, moreCount, more } = useShown(rows.length, DOCS_PAGE, `${query}|${filter}`)
  const visible = rows.slice(0, shown)

  usePageContext({
    tab: '',
    title: 'Data sources',
    context: {
      sources: sources?.length,
      documents: docs?.length,
      failing_files: (docs ?? []).filter((d) => d.status === 'failed').slice(0, 8).map((d) => ({ file: d.name, source: d.source, error: d.error })),
      stale_documents: (docs ?? []).filter((d) => d.status === 'stale').length,
      running,
      filter: filter === 'all' ? undefined : filter,
      load_error: loadError,
    },
  })

  return (
    <ModulePage title="Data sources & ingest" subtitle="What the knowledge base is built from, and how a run is going.">
      {error && <p className="dc-card dc-error" role="alert">{error}</p>}
      {notice && <p className="dc-card dc-muted" role="status">{notice}</p>}
      {loadError && <p className="dc-card dc-error" role="alert">Could not load: {loadError} <button type="button" className="dc-btn dc-btn--sm" onClick={() => void refresh()}>Retry</button></p>}

      <TileGrid mode="spans">
      <section className="dc-section" data-assist-id="ingest-summary" aria-labelledby="ingest-h-summary">
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-summary">Summary</h2></div>
          {docs === undefined ? <p className="dc-empty" role="status">Loading...</p> : (
            <>
              <p className={`ingest-verdict ingest-verdict--${v.tone}`} role="status">{v.text}</p>
              <div className="dc-kpis">
                <div className="dc-kpi"><div className="dc-kpi__label">Documents</div><div className="dc-kpi__value">{summary.documents}</div></div>
                <div className="dc-kpi"><div className="dc-kpi__label">Chunks</div><div className="dc-kpi__value">{summary.chunks}</div></div>
                <div className="dc-kpi"><div className="dc-kpi__label">Sources</div><div className="dc-kpi__value">{summary.sources}</div></div>
                <div className="dc-kpi"><div className="dc-kpi__label">Stale (over {STALE_DAYS} days)</div><div className="dc-kpi__value">{summary.stale}</div></div>
                <div className="dc-kpi" data-assist-id="ingest-kpi-failing"><div className="dc-kpi__label">Failing</div><div className="dc-kpi__value">{summary.failing}</div></div>
              </div>
            </>
          )}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-sources" aria-labelledby="ingest-h-sources">
        <div className="dc-card">
          <div className="dc-card__head">
            <h2 className="dc-card__title" id="ingest-h-sources">Sources</h2>
            {all.length > 0 && <button type="button" className="dc-btn dc-btn--sm" disabled={busy || running} onClick={() => askReindex('all documents', all, undefined, false)}>Re-index all</button>}
          </div>
          {sources === undefined ? <p className="dc-empty" role="status">Loading...</p> : sources.length === 0 ? <p className="dc-empty">No sources yet. Add data below.</p> : (
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Documents</th><th scope="col">Chunks</th><th scope="col">Last indexed</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                <tbody>
                  {sources.map((s) => (
                    <tr key={s.id}>
                      <td><span className="ingest-name">{s.name}</span></td>
                      <td>File upload</td>
                      <td>{s.documents}{s.failed > 0 && <span className="ingest-sub">{s.failed} failing</span>}{s.stale_docs > 0 && <span className="ingest-sub">{s.stale_docs} stale</span>}</td>
                      <td>{s.chunks}</td>
                      <td>{ago(s.last_indexed)}</td>
                      <td><span className={`dc-tag ${TONE[s.status]}`}>{s.status}</span></td>
                      <td>
                        <button type="button" className="dc-btn dc-btn--sm" disabled={busy || running} aria-label={`Re-index ${s.name}`}
                          onClick={() => askReindex(s.name, all.filter((d) => d.source_id === s.id), docIdsOfSource(all, s.id), true)}>Re-index</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-add-data" aria-labelledby="ingest-h-add" style={tileAt(1, 6)}>
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-add">Add data</h2></div>
          <AddData busy={running} onStart={() => undefined} onDemo={() => undefined} onAddUrl={() => Promise.resolve()} onStartFiles={(f) => void startUpload(f)} />
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-run" aria-labelledby="ingest-h-run" style={tileAt(7, 6)}>
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-run">Run progress</h2><RunViewToggle view={runView} onChange={setRunView} /></div>
          {runView === 'animation' ? <IngestOrb run={run} running={running} /> : <RunPanel run={run} busy={running || busy} onRetry={(file) => void startReindex({ files: [file], force: true }, run)} />}
        </div>
      </section>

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
          {docs === undefined ? <p className="dc-empty" role="status">Loading...</p> : all.length === 0 ? <p className="dc-empty">No documents yet. Add data above.</p> : rows.length === 0 ? <p className="dc-empty">No document matches the filter.</p> : (
            <>
              <ScrollList label="Documents" moreCount={moreCount} onMore={more} resetKey={`${query}|${filter}`}>
                <table className="dc-table">
                  <thead><tr><th scope="col">Name</th><th scope="col">Source</th><th scope="col">Chunks</th><th scope="col">Status</th><th scope="col">Last update</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {visible.map((d) => (
                      <tr key={d.id}>
                        <td><span className="ingest-name">{d.name}</span>{d.error && <span className="ingest-sub">{d.error}</span>}</td>
                        <td>{d.source}</td>
                        <td>{d.chunks}</td>
                        <td><span className={`dc-tag ${TONE[d.status]}`}>{d.status}</span></td>
                        <td>{ago(d.updated_at)}</td>
                        <td>
                          <div className="ingest-actions">
                            <button type="button" className="dc-btn dc-btn--sm" disabled={busy || running} aria-label={`Re-index ${d.name}`} onClick={() => askReindex(d.name, [d], [d.id], true)}>Re-index</button>
                            <button type="button" className="dc-btn dc-btn--sm" disabled={busy || running} aria-label={`Remove ${d.name}`} onClick={() => setPending({ kind: 'remove', doc: d })}>Remove</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollList>
            </>
          )}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-failed-files" aria-labelledby="ingest-h-failed">
        <FailedFilesCard />
      </section>

      <section className="dc-section" data-assist-id="ingest-feeds" aria-labelledby="ingest-h-feeds">
        <FeedsCard key={feedsKey} fetchFeeds={getFeeds} title="Feeds (one per run)" headingId="ingest-h-feeds" />
      </section>
      </TileGrid>

      <ConfirmDialog
        open={!!pending}
        title={pending?.kind === 'remove' ? 'Remove this document?' : 'Re-index?'}
        danger={pending?.kind === 'remove'}
        confirmLabel={pending?.kind === 'remove' ? 'Remove' : 'Re-index'}
        onCancel={() => setPending(undefined)}
        onConfirm={() => void confirm()}
      >
        {pending?.kind === 'remove' && <>This removes <strong>{pending.doc.name}</strong> ({pending.doc.chunks} chunks) from the vector store and the keyword index. The original file is kept.</>}
        {pending?.kind === 'reindex' && (
          <>
            <p>Re-index <strong>{pending.label}</strong> ({pending.docs} {pending.docs === 1 ? 'document' : 'documents'}, {pending.chunks} chunks) from the kept originals. Embedding calls cost money.</p>
            <label className="ingest-filter"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Re-embed even if the file is unchanged</label>
          </>
        )}
      </ConfirmDialog>
    </ModulePage>
  )
}
