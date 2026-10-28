import { Fragment, useEffect, useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ALL_MODES, getRetrievalConfig, searchRetrieval, useBackendStatus } from '../../../../api/dev-real'
import type { RetrievalHit, RetrievalMode, SearchReport } from '../../../../api/dev-real'
import { Callout } from '../../../../design-system'
import { BackendOffline } from '../../components'
import { formatMs } from './lab-logic'
import {
  BEST_RULE, FILTER_KEYS, K_OPTIONS, MODE_LABEL, MODE_TONE, alsoFoundBy, bestMode, buildRequest, contributionText, hitsOf,
  initialModes, loadHistory, loadModes, modeSummaries, noGoodMatch, pushHistory, reportModes, saveHistory, saveModes, scorePercent,
} from './search-compare-logic'
import type { FilterKey } from './search-compare-logic'

const SUGGESTIONS = ['refund with a saved card', 'POST /v2/checkout', 'E-4012']
const SKIP = new Set(['id', 'source', 'location'])

export function SearchCompare() {
  const { status, recheck } = useBackendStatus()
  const [modes, setModes] = useState<RetrievalMode[]>(() => initialModes(undefined, loadModes()))
  const [allowed, setAllowed] = useState<RetrievalMode[]>(ALL_MODES)
  const [k, setK] = useState(5)
  const [filters, setFilters] = useState<Partial<Record<FilterKey, string>>>({})
  const [text, setText] = useState('')
  const [history, setHistory] = useState<string[]>(loadHistory)
  const [report, setReport] = useState<SearchReport>()
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const seq = useRef(0)

  // initial toggles and k come from the backend config (once it is reachable)
  useEffect(() => {
    if (status !== 'online') return
    getRetrievalConfig().then((cfg) => {
      setModes(initialModes(cfg, loadModes()))
      setAllowed(ALL_MODES.filter((m) => cfg.modes.includes(m)))
      if (K_OPTIONS.includes(cfg.k)) setK(cfg.k)
    }, () => { /* keep the defaults; a search will show the real error */ })
  }, [status])

  async function run(question: string) {
    const q = question.trim()
    if (!q || running || modes.length === 0) return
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
  const toggle = (m: RetrievalMode) => {
    const next = modes.includes(m) ? modes.filter((x) => x !== m) : ALL_MODES.filter((x) => x === m || modes.includes(x))
    setModes(next)
    saveModes(next)
  }

  usePageContext({
    tab: 'search',
    title: 'Search compare',
    context: { question: text || undefined, modes, k, filters, running, error: error || undefined, hits_per_mode: report?.summary.hits_per_mode, overlap: report?.summary.overlap_count, fastest_mode: report?.summary.fastest_mode, top_source_per_mode: report?.summary.top_source_per_mode, no_good_match: report?.summary.no_good_match },
  })

  if (status === 'offline') return <BackendOffline onRetry={recheck} />

  return (
    <>
      <form className="sc-form" data-assist-id="search-question" onSubmit={submit}>
        <input className="dc-input" aria-label="Question" placeholder="Ask a question, an endpoint or an error code" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="dc-btn dc-btn--primary" disabled={running || !text.trim() || modes.length === 0}>{running ? 'Running...' : 'Run'}</button>
      </form>

      <div className="sc-controls">
        <fieldset className="sc-modes" data-assist-id="search-modes">
          <legend>Modes</legend>
          {ALL_MODES.map((m) => (
            <label key={m} className="sc-mode" data-tone={MODE_TONE[m]}>
              <input type="checkbox" aria-label={MODE_LABEL[m]} checked={modes.includes(m)} disabled={!allowed.includes(m)} onChange={() => toggle(m)} />
              {MODE_LABEL[m]}
            </label>
          ))}
        </fieldset>
        <label className="dc-field">Hits (k)
          <select className="dc-input" aria-label="Hits (k)" value={k} onChange={(e) => setK(Number(e.target.value))}>{K_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
        {FILTER_KEYS.map((key) => (
          <label key={key} className="dc-field">{key[0].toUpperCase() + key.slice(1)} (filter)
            <input className="dc-input sc-filter" aria-label={`${key[0].toUpperCase() + key.slice(1)} (filter)`} value={filters[key] ?? ''} placeholder="any" onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))} />
          </label>
        ))}
      </div>
      {modes.length === 0 && <p className="dc-muted" role="status">Turn on at least one mode.</p>}

      <div className="sc-chips" aria-label="Recent and example questions">
        {history.length > 0 && <span className="dc-faint">Recent:</span>}
        {history.map((q) => <button key={q} type="button" className="dc-btn dc-btn--sm" disabled={running} onClick={() => { void run(q) }}>{q}</button>)}
        {history.length === 0 && <><span className="dc-faint">Try:</span>{SUGGESTIONS.map((q) => <button key={q} type="button" className="dc-btn dc-btn--sm" disabled={running} onClick={() => { void run(q) }}>{q}</button>)}</>}
      </div>

      <div role="status" aria-live="polite">
        {status === 'checking' && !report && <p className="dc-muted">Checking the backend...</p>}
        {running && <p className="dc-muted">Searching...</p>}
      </div>
      {error && <p className="dc-card dc-error" role="alert">Search failed: {error}</p>}
      {!report && !running && !error && status === 'online' && <p className="dc-empty">Run a question to compare how each mode ranks the knowledge base.</p>}
      {report && <Results report={report} />}
    </>
  )
}

function Results({ report }: { report: SearchReport }) {
  const [raw, setRaw] = useState(false)
  const rows = modeSummaries(report)
  const best = bestMode(report)
  const none = noGoodMatch(report)
  const shown = reportModes(report)
  return (
    <section aria-label="Search results" data-assist-id="search-results">
      <div className="sc-summary dc-card">
        {none && <Callout role="alert">No good match in the knowledge base. The hits below are the closest, but none looks strong.</Callout>}
        <div className="sc-summary__head">
          <h2 className="dc-card__title">Summary for "{report.query}"</h2>
          {best ? (
            <span className="sc-best" tabIndex={0} title={BEST_RULE} aria-label={`Best for this question: ${MODE_LABEL[best.mode]}. Deciding metric: ${best.metric}. ${BEST_RULE}`}>
              Best for this question: <b>{MODE_LABEL[best.mode]}</b>
              <span className="sc-best__metric">by {best.metric}, {best.topScore.toFixed(2)}{best.tie ? ', tie broken by speed' : ''}</span>
            </span>
          ) : !none && <span className="dc-tag dc-tag--warn">No strong hit in any mode</span>}
        </div>
        <div className="dc-table-wrap">
          <table className="dc-table">
            <thead><tr><th scope="col">Mode</th><th scope="col">Hits</th><th scope="col">Top score</th><th scope="col">Top source</th><th scope="col">Time</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.mode} className={best?.mode === r.mode ? 'sc-row-best' : undefined}>
                  <th scope="row"><span className="sc-dot" data-tone={MODE_TONE[r.mode]} aria-hidden="true" />{MODE_LABEL[r.mode]}{best?.mode === r.mode && <> <span className="dc-tag dc-tag--ok">best</span></>}</th>
                  <td>{r.hits}</td>
                  <td>{r.topScore === null ? '-' : r.topScore.toFixed(2)}</td>
                  <td className="dc-mono">{r.topSource ?? '-'}</td>
                  <td>{r.ms === null ? '-' : formatMs(r.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="sc-meta">
          Overlap: <b>{report.summary.overlap_count}</b> {report.summary.overlap_count === 1 ? 'hit was' : 'hits were'} found by both semantic and keyword.
          {report.summary.fastest_mode && <> Fastest: <b>{MODE_LABEL[report.summary.fastest_mode as RetrievalMode] ?? report.summary.fastest_mode}</b>.</>}
        </p>
      </div>

      <div className="sc-cols" data-count={shown.length}>
        {shown.map((m) => (
          <div key={m} className="sc-col">
            <h3 className="sc-col__title"><span className="sc-dot" data-tone={MODE_TONE[m]} aria-hidden="true" />{MODE_LABEL[m]} <span className="dc-faint">{hitsOf(report, m).length} hits</span></h3>
            {hitsOf(report, m).length === 0 && <p className="dc-muted">No hits.</p>}
            <ol className="sc-hits">
              {hitsOf(report, m).map((h) => <Hit key={h.id} hit={h} mode={m} report={report} />)}
            </ol>
          </div>
        ))}
      </div>

      <div className="sc-raw">
        <button type="button" className="dc-btn dc-btn--sm" aria-expanded={raw} onClick={() => setRaw((v) => !v)}>{raw ? 'Hide raw report' : 'Show raw report'}</button>
        {raw && <pre className="dc-code sc-code" tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>}
      </div>
    </section>
  )
}

function Hit({ hit, mode, report }: { hit: RetrievalHit; mode: RetrievalMode; report: SearchReport }) {
  const [open, setOpen] = useState(false)
  const also = alsoFoundBy(report, mode, hit.id)
  const contrib = contributionText(hit)
  const meta = Object.entries(hit.metadata).filter(([key]) => !SKIP.has(key))
  return (
    <li className="sc-hit" data-weak={hit.weak ? 'true' : undefined}>
      <div className="sc-hit__top">
        <span className="sc-rank">{hit.rank}</span>
        <div className="sc-bar" role="meter" aria-label={`Score ${hit.score.toFixed(2)}`} aria-valuemin={0} aria-valuemax={1} aria-valuenow={hit.score}>
          <span style={{ width: `${scorePercent(hit.score)}%`, background: `var(--chart-${MODE_TONE[mode]})` }} />
        </div>
        <span className="sc-score">{hit.score.toFixed(2)}</span>
      </div>
      <div className="sc-src"><b>{hit.source || hit.id}</b>{hit.location && <span className="dc-mono"> {hit.location}</span>}</div>
      <div className="sc-badges">
        {hit.exact_match && <span className="dc-tag dc-tag--ok">exact match</span>}
        {hit.weak && <span className="dc-tag dc-tag--warn">weak</span>}
        {also.map((o) => <span key={o} className="dc-tag">also found by {o}</span>)}
        {mode === 'hybrid' && contrib && <span className="dc-tag dc-tag--slice">{contrib}</span>}
      </div>
      <button type="button" className="dc-btn dc-btn--ghost sc-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Hide details' : 'Show details'}</button>
      <Link className="dc-btn dc-btn--ghost sc-more" to={`/dev/vectors?focus=${encodeURIComponent(hit.id)}`}>Show on vector map</Link>
      {open && (
        <div className="sc-details">
          <p className="sc-snippet">{hit.snippet}</p>
          <dl className="sc-meta-list">
            <dt>Raw score</dt><dd>{hit.raw_score}</dd>
            <dt>Chunk id</dt><dd className="dc-mono">{hit.id}</dd>
            {meta.map(([key, v]) => <Fragment key={key}><dt>{key}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></Fragment>)}
          </dl>
        </div>
      )}
    </li>
  )
}
