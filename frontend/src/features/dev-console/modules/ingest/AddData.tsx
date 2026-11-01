import { useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import type { IngestInput } from '../../../../api/dev-types'
import { Callout } from '../../../../design-system'
import { isHttpUrl, kindFromName, SUPPORTED_KINDS } from './helpers'
import { feedMock, openMockFolder } from '../../../../api/ingest-api'
import { clampPercent, DEFAULT_BUGGY_PERCENT, isUploadable, mockSummary } from './ingest-logic'

interface Props {
  busy: boolean
  onStart: (inputs: IngestInput[]) => void
  onDemo: () => void
  onAddUrl: (input: { kind: 'swagger_url' | 'postman_url'; location: string; name?: string }) => Promise<void>
  /** Real mode: the chosen files are uploaded for real; the demo files and URL sources (mock only) are hidden. */
  onStartFiles?: (files: File[], slow: boolean) => void
}

type Queued = IngestInput & { file: File }

export function AddData({ busy, onStart, onDemo, onAddUrl, onStartFiles }: Props) {
  const real = !!onStartFiles
  const showMock = real && !import.meta.env.PROD // Feed mock spends model money and its files are lost on a restart: local only
  const [queue, setQueue] = useState<Queued[]>([])
  const [over, setOver] = useState(false)
  const [slow, setSlow] = useState(false) // slow motion: only waiting time between steps; kept in this component only
  const fileRef = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState<'swagger_url' | 'postman_url'>('swagger_url')
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  const [adding, setAdding] = useState(false)
  const [buggy, setBuggy] = useState(String(DEFAULT_BUGGY_PERCENT))
  const [feeding, setFeeding] = useState(false)
  const [mockMsg, setMockMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)

  function take(files: FileList | File[]) {
    const next: Queued[] = Array.from(files).map((f) => ({ name: f.name, size_kb: Math.max(1, Math.round(f.size / 1024)), kind: kindFromName(f.name), file: f }))
    setQueue((q) => [...q, ...next.filter((n) => !q.some((x) => x.name === n.name))])
  }
  function onDrop(e: DragEvent) {
    e.preventDefault()
    setOver(false)
    if (e.dataTransfer.files.length) take(e.dataTransfer.files)
  }
  async function submitUrl(e: FormEvent) {
    e.preventDefault()
    if (!isHttpUrl(url)) { setMsg({ tone: 'bad', text: 'Enter a full http(s) URL, for example https://example.com/openapi.json.' }); return }
    setAdding(true)
    setMsg(null)
    try {
      await onAddUrl({ kind, location: url.trim(), name: name.trim() || undefined })
      setMsg({ tone: 'ok', text: 'Source added and indexed.' })
      setUrl('')
      setName('')
    } catch (err) {
      setMsg({ tone: 'bad', text: err instanceof Error ? err.message : 'Could not add the source.' })
    } finally {
      setAdding(false)
    }
  }
  async function feedMockData() {
    const pct = clampPercent(buggy)
    setBuggy(String(pct))
    setFeeding(true)
    setMockMsg(null)
    try {
      const res = await feedMock(pct)
      const summary = mockSummary(res)
      let opened = false
      try { opened = (await openMockFolder(res.folder)).opened } catch { /* the path in the message is the fallback */ }
      setMockMsg({ tone: summary.tone, text: `${summary.text} ${opened ? 'The folder is open.' : 'Open the folder yourself.'}` })
    } catch (err) {
      setMockMsg({ tone: 'bad', text: err instanceof Error ? err.message : 'Could not generate mock data.' })
    } finally {
      setFeeding(false)
    }
  }
  const isOk = (q: Queued) => (real ? isUploadable(q.name) : SUPPORTED_KINDS.includes(q.kind))
  const unsupported = queue.filter((q) => !isOk(q))

  return (
    <div className="ingest-add">
      <div className="dc-stack">
        <div className="ingest-drop" data-over={over} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
          <strong>Drop files here</strong>
          <span className="dc-muted">{real ? 'json, md, txt, tex or pdf' : 'json, latex, text or pdf'}</span>
          <input ref={fileRef} id="ingest-file-input" type="file" multiple accept={real ? '.json,.tex,.txt,.md,.pdf' : '.json,.tex,.latex,.txt,.md,.pdf'} aria-label="Choose files to ingest" onChange={(e) => { if (e.target.files) take(e.target.files); e.target.value = '' }} />
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => fileRef.current?.click()}>Choose files</button>
        </div>
        {queue.length > 0 && (
          <>
            <ul className="ingest-queue" aria-label="Files ready to ingest">
              {queue.map((q) => (
                <li key={q.name}>
                  <span>{q.name} <span className="dc-faint">{q.size_kb} KB</span>{!isOk(q) && <> <span className="dc-tag dc-tag--warn">unsupported</span></>}</span>
                  <button type="button" className="dc-btn dc-btn--ghost dc-btn--sm" onClick={() => setQueue((x) => x.filter((y) => y.name !== q.name))} aria-label={`Remove ${q.name} from the list`}>Remove</button>
                </li>
              ))}
            </ul>
            {unsupported.length > 0 && <p className="ingest-msg dc-muted">{real ? 'Remove the unsupported files to start.' : 'Unsupported files fail at loading; the others continue.'}</p>}
          </>
        )}
        <div className="dc-row">
          <button type="button" className="dc-btn dc-btn--primary" disabled={busy || queue.length === 0 || (real && unsupported.length > 0)} onClick={() => { if (onStartFiles) onStartFiles(queue.map((q) => q.file), slow); else onStart(queue); setQueue([]) }}>Start ingest</button>
          {!real && <button type="button" className="dc-btn" disabled={busy} onClick={onDemo}>Run demo files</button>}
          {showMock && <>
            <button type="button" className="dc-btn ingest-feed" disabled={busy || feeding} onClick={() => void feedMockData()}>{feeding ? 'Generating mock data…' : 'Feed mock'}</button>
            <label className="ingest-filter">Buggy chance
              <input className="dc-input ingest-pct" type="number" inputMode="numeric" min={0} max={100} step={1} value={buggy} disabled={feeding} aria-label="Buggy chance in percent" onChange={(e) => setBuggy(e.target.value)} onBlur={() => setBuggy(String(clampPercent(buggy)))} />%
            </label>
          </>}
        </div>
        {real && <div data-assist-id="ingest-slow-motion">
          <label className="ingest-filter"><input type="checkbox" checked={slow} onChange={(e) => setSlow(e.target.checked)} /> Slow motion (so you can watch the run)</label>
          <p className="ingest-msg dc-muted">Only adds waiting time between steps, no extra cost.</p>
        </div>}
        {showMock && mockMsg && <Callout compact tone={mockMsg.tone} role={mockMsg.tone === 'bad' ? 'alert' : 'status'}>{mockMsg.text}</Callout>}
        {showMock && feeding && <p className="ingest-msg dc-muted" role="status">Generating mock data…</p>}
      </div>
      {!real && <form className="ingest-form" onSubmit={submitUrl} noValidate>
        <label className="dc-field">Kind
          <select className="dc-input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="swagger_url">Swagger / OpenAPI URL</option>
            <option value="postman_url">Postman collection URL</option>
          </select>
        </label>
        <label className="dc-field">URL
          <input className="dc-input" type="url" inputMode="url" placeholder="https://example.com/openapi.json" value={url} onChange={(e) => setUrl(e.target.value)} aria-invalid={msg?.tone === 'bad'} />
        </label>
        <label className="dc-field">Name (optional)
          <input className="dc-input" type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div><button type="submit" className="dc-btn" disabled={adding || url.trim() === ''}>{adding ? 'Adding…' : 'Add URL source'}</button></div>
        {msg && <Callout compact tone={msg.tone} role={msg.tone === 'bad' ? 'alert' : 'status'}>{msg.text}</Callout>}
      </form>}
    </div>
  )
}
