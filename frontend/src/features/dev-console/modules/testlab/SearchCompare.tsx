import { Fragment, useEffect, useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ALL_MODES, getRetrievalConfig, searchRetrieval } from '../../../../api/dev-real'
import { useBackendStatus } from '../../useBackendStatus'
import type { RetrievalHit, RetrievalMode, SearchReport } from '../../../../api/dev-real'
import { Callout, Fold, ScrollList, Segmented, actionLinkClass } from '../../../../design-system'
import type { ListColumn } from '../../../../design-system'
import { BackendOffline } from '../../components'
import { formatMs, formatScore } from '../../../../api/format'
import {
  FILTER_KEYS, K_OPTIONS, MODE_LABEL, MODE_TONE, buildRequest, contributionText, hitsOf, initialMode, loadHistory, loadModes,
  noGoodMatch, pushHistory, saveHistory, saveModes, scorePercent, shownMode,
} from './search-compare-logic'
import type { FilterKey } from './search-compare-logic'

const SUGGESTIONS = ['create a PayPal order', 'POST /v2/checkout/orders', 'authorize order payment', 'X-Request-ID header', 'SEPA credit transfer']
const SKIP = new Set(['id', 'source', 'location'])
const cap = (key: string) => key[0].toUpperCase() + key.slice(1)

export function SearchCompare({ active }: { active: boolean }) {
  const { status, recheck } = useBackendStatus()
  const [mode, setMode] = useState<RetrievalMode>(() => initialMode(undefined, loadModes()))
  const modes = [mode]
  const [allowed, setAllowed] = useState<RetrievalMode[]>(ALL_MODES)
  const [k, setK] = useState(5)
  const [filters, setFilters] = useState<Partial<Record<FilterKey, string>>>({})
  const [text, setText] = useState('')
  const [history, setHistory] = useState<string[]>(loadHistory)
  const [report, setReport] = useState<SearchReport>()
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const seq = useRef(0)
  const activeFilters = FILTER_KEYS.filter((key) => filters[key]?.trim()).length

  // initial toggles and k come from the backend config (once it is reachable)
  useEffect(() => {
    if (status !== 'online') return
    getRetrievalConfig().then((cfg) => {
      setMode(initialMode(cfg, loadModes()))
      setAllowed(ALL_MODES.filter((m) => cfg.modes.includes(m)))
      if (K_OPTIONS.includes(cfg.k)) setK(cfg.k)
    }, () => { /* keep the defaults; a search will show the real error */ })
  }, [status])

  async function run(question: string) {
    const q = question.trim()
    if (!q || running) return
    const id = ++seq.current
    setRunning(true)
    setError('')
    setText(q)
    try {
      const r = await searchRetrieval(buildRequest(q, modes, k, filters))
      if (id !== seq.current) return
      setReport(r)
      const next = pushHistory(history, q)
      setHistory(next)
      saveHistory(next)
    } catch (e) {
      if (id === seq.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (id === seq.current) setRunning(false)
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void run(text) }
  const pick = (m: RetrievalMode) => {
    setMode(m)
    saveModes([m])
  }

  usePageContext(!active ? null : {
    tab: '',
    title: 'Playground (custom search)',
    context: { mode: 'custom', question: text || undefined, modes, k, filters, running, error: error || undefined, hits: report ? hitsOf(report, mode).length : undefined, top_score: report ? hitsOf(report, mode)[0]?.score : undefined, top_source: report ? hitsOf(report, mode)[0]?.source : undefined, ms: report?.ms[mode], no_good_match: report?.summary.no_good_match },
  })

  if (status === 'offline') return <BackendOffline onRetry={recheck} />

  return (
    <>
      <form className="sc-form" data-assist-id="search-question" onSubmit={submit}>
        <input className="dc-input" aria-label="Question" placeholder="Ask a question, an endpoint or an error code" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="dc-btn dc-btn--primary" disabled={running || !text.trim()}>{running ? 'Running...' : 'Run'}</button>
      </form>

      <div className="sc-controls">
        <div className="dc-field">
          <span>Mode</span>
          <Segmented<RetrievalMode>
            label="Search mode" data-assist-id="search-modes"
            options={ALL_MODES.map((m) => ({ value: m, label: MODE_LABEL[m], disabled: !allowed.includes(m) }))}
            value={mode} onChange={pick}
          />
        </div>
        <label className="dc-field">Hits (k)
          <select className="dc-input" aria-label="Hits (k)" value={k} onChange={(e) => setK(Number(e.target.value))}>{K_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
      </div>
      <Fold title={`Filters (${activeFilters} active)`} className="sc-filters">
        <div className="sc-controls">
          {FILTER_KEYS.map((key) => (
            <label key={key} className="dc-field">{cap(key)} (filter)
              <input className="dc-input sc-filter" aria-label={`${cap(key)} (filter)`} value={filters[key] ?? ''} placeholder="any" onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))} />
            </label>
          ))}
        </div>
      </Fold>

      <div className="sc-chips" aria-label="Recent and example questions">
        {history.length > 0 && <span className="dc-faint">Recent:</span>}
        {history.map((q) => <button key={q} type="button" className="dc-btn dc-btn--sm" disabled={running} onClick={() => { void run(q) }}>{q}</button>)}
        <span className="dc-faint">Try:</span>
        {SUGGESTIONS.filter((q) => !history.includes(q)).map((q) => <button key={q} type="button" className="dc-btn dc-btn--sm" disabled={running} onClick={() => { void run(q) }}>{q}</button>)}
      </div>

      <div role="status" aria-live="polite">
        {status === 'checking' && !report && <p className="dc-muted">Checking the backend...</p>}
        {running && <p className="dc-muted">Searching...</p>}
      </div>
      {error && <p className="dc-card dc-error" role="alert">Search failed: {error}</p>}
      {!report && !running && !error && status === 'online' && <p className="dc-empty">Run a question to see which chunks this mode finds.</p>}
      {report && <Results report={report} />}
    </>
  )
}

interface Row { hit: RetrievalHit; mode: RetrievalMode }

function Results({ report }: { report: SearchReport }) {
  const mode = shownMode(report)
  const hits = mode ? hitsOf(report, mode) : []
  const none = noGoodMatch(report)
  const ms = mode ? report.ms[mode] : undefined
  const rows: Row[] = mode ? hits.map((hit) => ({ hit, mode })) : []
  const columns: ListColumn<Row>[] = [
    { key: 'rank', header: '#', width: 36, cell: (r) => r.hit.rank },
    { key: 'score', header: 'Score', width: 130, cell: (r) => <Score hit={r.hit} mode={r.mode} /> },
    { key: 'source', header: 'Source', cell: (r) => <HitSource hit={r.hit} /> },
    { key: 'tags', header: 'Why', width: 170, cell: (r) => <HitTags hit={r.hit} mode={r.mode} /> },
  ]
  return (
    <section aria-label="Search results" data-assist-id="search-results">
      {none && <Callout role="alert">No good match in the knowledge base. The hits below are the closest, but none looks strong.</Callout>}
      <p className="sc-stats" aria-label={`Summary for "${report.query}"`}>
        {mode && <span><b>Mode</b> <span className="sc-dot" data-tone={MODE_TONE[mode]} aria-hidden="true" />{MODE_LABEL[mode]}</span>}
        <span><b>Hits</b> {hits.length}</span>
        <span><b>Top score</b> {hits[0] ? formatScore(hits[0].score) : '-'}</span>
        <span className="sc-stats__src"><b>Top source</b> <span className="dc-mono">{hits[0]?.source ?? '-'}</span></span>
        <span><b>Time</b> {ms === undefined ? '-' : formatMs(ms)}</span>
      </p>
      {rows.length === 0
        ? <p className="dc-muted">No hits.</p>
        : <ScrollList label="Search hits" rows={rows} columns={columns} rowKey={(r) => r.hit.id} page={10} height={380} resetKey={report} />}
      <Fold title="Raw report" className="sc-raw">
        <pre className="dc-code sc-code" tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>
      </Fold>
    </section>
  )
}

function Score({ hit, mode }: { hit: RetrievalHit; mode: RetrievalMode }) {
  return (
    <span className="sc-hit__top">
      <span className="sc-bar" role="meter" aria-label={`Score ${formatScore(hit.score)}`} aria-valuemin={0} aria-valuemax={1} aria-valuenow={hit.score}>
        <span style={{ width: `${scorePercent(hit.score)}%`, background: `var(--chart-${MODE_TONE[mode]})` }} />
      </span>
      <span className="sc-score">{formatScore(hit.score)}</span>
    </span>
  )
}

function HitTags({ hit, mode }: { hit: RetrievalHit; mode: RetrievalMode }) {
  const contrib = contributionText(hit)
  return (
    <span className="sc-badges">
      {hit.exact_match && <span className="dc-tag dc-tag--ok">exact match</span>}
      {hit.weak && <span className="dc-tag dc-tag--warn">weak</span>}
      {mode === 'hybrid' && contrib && <span className="dc-tag dc-tag--slice">{contrib}</span>}
    </span>
  )
}

function HitSource({ hit }: { hit: RetrievalHit }) {
  const meta = Object.entries(hit.metadata).filter(([key]) => !SKIP.has(key))
  return (
    <div className="sc-src" data-weak={hit.weak ? 'true' : undefined}>
      <b>{hit.source || hit.id}</b>{hit.location && <span className="dc-mono"> {hit.location}</span>}
      {' '}<Link className={actionLinkClass()} to={`/dev/ingest?focus=${encodeURIComponent(hit.id)}`} aria-label={`Show ${hit.source || hit.id} on the map`}>Show on map</Link>
      <Fold title="Details">
        <p className="sc-snippet">{hit.snippet}</p>
        <dl className="sc-meta-list">
          <dt>Raw score</dt><dd>{hit.raw_score}</dd>
          <dt>Chunk id</dt><dd className="dc-mono">{hit.id}</dd>
          {meta.map(([key, v]) => <Fragment key={key}><dt>{key}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></Fragment>)}
        </dl>
      </Fold>
    </div>
  )
}
