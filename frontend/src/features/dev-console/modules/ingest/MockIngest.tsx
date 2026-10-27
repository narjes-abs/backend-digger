import { useEffect, useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { IngestEvent, IngestInput, IngestRunRecord, SourceItem, SourceStatus } from '../../../../api/dev-types'
import { applyIngestEvent, formatAgo, newRunRecord } from '../../../../api/dev-logic'
import { AsyncView, ConfirmDialog, ModulePage, RawLogLink } from '../../components'
import { useDevClient } from '../../context'
import { useAsync } from '../../hooks'
import { AddData } from './AddData'
import { FeedsCard } from './FeedsCard'
import { FailedFilesCard } from './FailedFiles'
import { IngestOrb, RunViewToggle } from './IngestOrb'
import type { RunView } from './IngestOrb'
import { RunPanel } from './RunPanel'
import { sourceLog } from './logrefs'
import { TileGrid, tileAt } from '../../../../design-system'
import './ingest.css'

const KIND_LABEL: Record<SourceItem['kind'], string> = { file_upload: 'File upload', swagger_url: 'Swagger URL', postman_url: 'Postman URL', git_repo: 'Git repo' }
const STATUS_TONE: Record<SourceStatus, string> = { indexed: 'dc-tag--ok', stale: 'dc-tag--warn', failed: 'dc-tag--bad', paused: '', indexing: '' }

export function MockIngest() {
  const client = useDevClient()
  const sourcesQ = useAsync((c) => c.listSources())
  const [feedsKey, setFeedsKey] = useState(0)
  const reloadFeeds = () => setFeedsKey((k) => k + 1)
  const runQ = useAsync((c) => c.getLastIngestRun())
  const [sourcesOverride, setSourcesOverride] = useState<SourceItem[]>()
  const [run, setRun] = useState<IngestRunRecord | null>(null)
  const [running, setRunning] = useState(false)
  const [runView, setRunView] = useState<RunView>('animation')
  const [error, setError] = useState<string>()
  const [rowBusy, setRowBusy] = useState<string>()
  const [toRemove, setToRemove] = useState<SourceItem>()
  const abortRef = useRef<AbortController | undefined>(undefined)
  const touchedRun = useRef(false)

  // the saved run comes back after a reload (unless a run was already started here)
  useEffect(() => { if (runQ.data !== undefined && !touchedRun.current) setRun(runQ.data) }, [runQ.data])
  useEffect(() => () => abortRef.current?.abort(), [])

  async function consume(stream: AsyncIterable<IngestEvent>, initial: IngestRunRecord) {
    let rec = initial
    touchedRun.current = true
    setRun(rec)
    setRunning(true)
    setError(undefined)
    try {
      for await (const ev of stream) {
        rec = applyIngestEvent(rec, ev)
        setRun(rec)
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The run stopped unexpectedly.')
    } finally {
      setRunning(false)
      setSourcesOverride(undefined)
      sourcesQ.reload()
      reloadFeeds()
    }
  }

  function start(inputs: IngestInput[]) {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const rec = newRunRecord(`run-${inputs.length}`, new Date(0).toISOString(), inputs.map((i) => i.name))
    void consume(client.startIngest(inputs, ac.signal), rec)
  }
  async function startDemo() {
    try { start(await client.getDemoIngestFiles()) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the demo files.') }
  }
  function retry(file: string) {
    if (!run) return
    const ac = new AbortController()
    abortRef.current = ac
    void consume(client.retryIngestFile(file, ac.signal), run)
  }

  async function act(id: string, action: 'reindex' | 'pause' | 'resume' | 'remove') {
    setRowBusy(id)
    setError(undefined)
    try {
      setSourcesOverride(await client.sourceAction(id, action))
      reloadFeeds()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The action failed.')
    } finally {
      setRowBusy(undefined)
    }
  }
  async function addUrl(input: { kind: 'swagger_url' | 'postman_url'; location: string; name?: string }) {
    setSourcesOverride(await client.addUrlSource(input))
    reloadFeeds()
  }

  const sources = sourcesOverride ?? sourcesQ.data

  usePageContext({
    tab: '',
    title: 'Data sources',
    context: {
      demo: true,
      sources: (sourcesOverride ?? sourcesQ.data)?.length,
      running,
      last_run_files: run?.files.length,
      failed_files: run?.files.filter((f) => f.error).slice(0, 8).map((f) => ({ file: f.file, error: f.error?.message })),
      error,
    },
  })

  return (
    <ModulePage title="Data sources & ingest" subtitle="What the knowledge base is built from, and how a run is going.">
      {error && <p className="dc-card dc-error" role="alert">{error}</p>}

      <TileGrid mode="spans">
      <section className="dc-section" data-assist-id="ingest-sources" aria-labelledby="ingest-h-sources">
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-sources">Sources</h2></div>
          <AsyncView state={{ ...sourcesQ, data: sources }}>
            {(list) => list.length === 0 ? <p className="dc-empty">No sources yet. Add data below.</p> : (
              <div className="dc-table-wrap">
                <table className="dc-table">
                  <thead><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Documents</th><th scope="col">Chunks</th><th scope="col">Last indexed</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {list.map((s) => {
                      const busy = rowBusy === s.id
                      return (
                        <tr key={s.id}>
                          <td><span className="ingest-name">{s.name}</span>{s.location && <span className="ingest-sub">{s.location}</span>}</td>
                          <td>{KIND_LABEL[s.kind]}{s.slice && <> <span className="dc-tag dc-tag--slice">{s.slice}</span></>}</td>
                          <td><RawLogLink log={sourceLog(s.name)}>{s.documents}</RawLogLink></td>
                          <td><RawLogLink log={sourceLog(s.name)}>{s.chunks}</RawLogLink></td>
                          <td>{formatAgo(s.last_indexed)}</td>
                          <td><span className={`dc-tag ${STATUS_TONE[s.status]}`}>{s.status}</span></td>
                          <td>
                            <div className="ingest-actions">
                              <button type="button" className="dc-btn dc-btn--sm" disabled={busy || s.status === 'paused'} onClick={() => void act(s.id, 'reindex')} aria-label={`Re-index ${s.name}`}>{busy ? 'Working…' : 'Re-index'}</button>
                              <button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={() => void act(s.id, s.status === 'paused' ? 'resume' : 'pause')} aria-label={`${s.status === 'paused' ? 'Resume' : 'Pause'} ${s.name}`}>{s.status === 'paused' ? 'Resume' : 'Pause'}</button>
                              <button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={() => setToRemove(s)} aria-label={`Remove ${s.name}`}>Remove</button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </AsyncView>
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-add-data" aria-labelledby="ingest-h-add" style={tileAt(1, 6)}>
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-add">Add data</h2></div>
          <AddData busy={running} onStart={start} onDemo={() => void startDemo()} onAddUrl={addUrl} />
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-run" aria-labelledby="ingest-h-run" style={tileAt(7, 6)}>
        <div className="dc-card">
          <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-run">Run progress</h2><RunViewToggle view={runView} onChange={setRunView} /></div>
          {runView === 'animation' ? <IngestOrb run={run} running={running} /> : <RunPanel run={run} busy={running} onRetry={retry} />}
        </div>
      </section>

      <section className="dc-section" data-assist-id="ingest-failed-files" aria-labelledby="ingest-h-failed">
        <FailedFilesCard />
      </section>

      <section className="dc-section" data-assist-id="ingest-documents" aria-labelledby="ingest-h-docs">
        <FeedsCard key={feedsKey} />
      </section>
      </TileGrid>

      <ConfirmDialog open={!!toRemove} title="Remove this source?" danger confirmLabel="Remove" onCancel={() => setToRemove(undefined)} onConfirm={() => { const s = toRemove; setToRemove(undefined); if (s) void act(s.id, 'remove') }}>
        {toRemove && <>This removes <strong>{toRemove.name}</strong> and its {toRemove.documents} documents ({toRemove.chunks} chunks) from the knowledge base.</>}
      </ConfirmDialog>
    </ModulePage>
  )
}
