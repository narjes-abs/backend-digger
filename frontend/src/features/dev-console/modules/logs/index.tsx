import './logs.css'
import { usePageContext } from '../../assistant/page-context'
import { useSearchParams } from 'react-router-dom'
import { LOG_RANGE_LABEL, type LogRun, type LogRange, type LogStats, type RealLogArea } from '../../../../api/dev-real'
import type { LogArea, LogLevel } from '../../../../api/dev-types'
import { bucketLabel, formatDateTime } from '../../../../api/dev-logic'
import { AsyncView, BackendOffline, ModulePage, RawLogLink } from '../../components'
import { useAsync } from '../../hooks'
import { formatShare } from '../../../../api/format'
import { allAreasOf, areaOf, queryOf, rangeOf, withArea, withParam, withRange } from './page-state'
import { filterTerm, summaryLine, toggleTerm } from './query'
import { SearchBox } from './search-box'
import { ErrorsFold } from './ErrorsFold'
import { useOnActivate } from '../../keep-alive'
import { useLogsSource, type LogsSource } from './source'
import { useLogsEntries, useMatchingStats } from './use-logs-entries'
import { Fold, RunLabel, ScrollList, Sparkline, StatusTag } from '../../../../design-system'

const RUN_FIELDS = new Set(['run_id', 'run_name', 'source']) // shown in the Run column, not as pills
const LEVEL_TAG: Record<LogLevel, string> = { DEBUG: 'dc-tag', INFO: 'dc-tag', WARN: 'dc-tag dc-tag--warn', ERROR: 'dc-tag dc-tag--bad' }
const RANGES: LogRange[] = ['24h', '7d', '30d']
type SetParam = (k: string, v: string) => void

const rawRef = (area: RealLogArea, line?: number) => ({ area: area as LogArea, line }) // the viewer route also serves eval

function SummaryCards({ all, area, pick, runs }: { all: LogStats[]; area: RealLogArea; pick: (a: RealLogArea) => void; runs: LogRun[] }) {
  const unit = all[0]?.unit === 'day' ? 'day' : 'hour'
  const phase = runs[0]?.phase || '-' // runs come newest first: the step of the most recent run across the areas
  return (
    <section className="dc-card" data-assist-id="logs-summary" aria-label="Areas">
      <div className="logs-phase" data-assist-id="logs-phase"><span className="dc-faint">Phase</span> <strong>{phase}</strong></div>
      <div className="dc-grid logs-cards" style={{ ['--dc-min' as string]: '200px' }}>
        {all.map((s) => (
          <button key={s.area} type="button" data-assist-id={`logs-area-${s.area}`} className={`logs-card${s.area === area ? ' is-active' : ''}`} aria-pressed={s.area === area} onClick={() => pick(s.area)}>
            <span className="logs-card__head">
              <strong>{s.area}</strong>
              <StatusTag tone={s.counts.ERROR > 0 ? 'bad' : undefined}>{s.counts.ERROR} {s.counts.ERROR === 1 ? 'error' : 'errors'}</StatusTag>
            </span>
            <Sparkline values={s.buckets.map((b) => b.info + b.warn + b.error)} ariaLabel={`${s.area}: events per ${unit}`} tone={s.counts.ERROR > 0 ? 'bad' : 1} />
            <span className="logs-card__nums"><span><b>{s.total}</b> events</span><span><b>{formatShare(s.problem_share)}</b> warn/err</span>{s.busiest && <span>busiest {unit} <b>{bucketLabel(s.busiest.t, unit)}</b></span>}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

const SKELETON_ROWS = 9

function EntriesTable({ source, area, params, setParam }: { source: LogsSource; area: RealLogArea; params: URLSearchParams; setParam: SetParam }) {
  const q = queryOf(params)
  const all = allAreasOf(params)
  const { rows, total, summary, busy, error, draft, edit, syntax, ctx, commit, more, retry, tick, pageSize } = useLogsEntries({ source, area, q, all, setParam })
  const add = (field: string, value: string, exclude = false) => edit((d) => toggleTerm(d, filterTerm(field, value, exclude)))
  const loading = busy && rows.length === 0 && !error
  const summaryText = syntax ? 'Fix the underlined part to search.' : loading ? 'Searching...' : error ? '' : summary ? summaryLine(summary) : `${total} ${total === 1 ? 'entry matches' : 'entries match'}`
  const oldBackend = !busy && !error && !!q.trim() && !summary

  return (
    <section className="dc-card" data-assist-id="logs-entries" aria-labelledby="logs-entries">
      <div className="dc-card__head"><h2 className="dc-card__title" id="logs-entries">Latest entries</h2></div>
      <form className="logs-filters" data-assist-id="logs-filters" role="search" aria-label="Filter entries" onSubmit={(e) => e.preventDefault()}>
        <SearchBox value={draft} onChange={edit} onCommit={commit} ctx={ctx} />
        <label className="logs-all"><input type="checkbox" checked={all} onChange={(e) => setParam('all', e.target.checked ? '1' : '')} /> All areas</label>
      </form>
      <div className="logs-meta" role="status" aria-live="polite">
        <span>{summaryText}</span>
        {!syntax && !error && summary && rows.length < total && <span className="dc-faint">showing {rows.length}</span>}
        {oldBackend && <span className="dc-faint">The backend looks older than this page and may ignore the search: restart it.</span>}
      </div>
      <ScrollList label="Log entries" busy={busy} resetKey={`${area}|${q}|${all}|${tick}`} moreCount={error ? 0 : Math.max(0, Math.min(pageSize, total - rows.length))} onMore={more}>
        <table className="dc-table logs-table" data-assist-id="logs-table">
          <thead><tr><th scope="col">Time</th>{all && <th scope="col">Area</th>}<th scope="col">Level</th><th scope="col">Run</th><th scope="col">Message</th><th scope="col">Raw</th></tr></thead>
          <tbody>
            {loading ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <tr key={i} className="logs-skel-row" aria-hidden="true">
                <td><span className="logs-skel" style={{ width: 120 }} /></td>{all && <td><span className="logs-skel" style={{ width: 56 }} /></td>}<td><span className="logs-skel" style={{ width: 44 }} /></td><td><span className="logs-skel" style={{ width: 90 }} /></td>
                <td><span className="logs-skel" style={{ width: `${60 + ((i * 17) % 35)}%` }} /></td><td><span className="logs-skel" style={{ width: 40 }} /></td>
              </tr>
            )) : error ? null : rows.map((e) => (
              <tr key={`${e.area}-${e.line}`}>
                <td className="logs-time">{formatDateTime(e.time)}</td>
                {all && <td><button type="button" className="logs-pill" title={`Filter by area ${e.area}`} onClick={(ev) => add('area', e.area, ev.shiftKey)}>{e.area}</button></td>}
                <td><button type="button" className={`${LEVEL_TAG[e.level]} logs-tagbtn`} title={`Filter by level ${e.level} (Shift: leave out)`} onClick={(ev) => add('level', e.level.toLowerCase(), ev.shiftKey)}>{e.level}</button></td>
                <td className="logs-run-cell">
                  <RunLabel {...e.fields} areas={[e.area]} onClick={e.fields.run_id ? () => add('run_id', e.fields.run_id) : undefined} />
                </td>
                <td className="logs-msg dc-mono">
                  <span>{e.text}</span>
                  {Object.keys(e.fields).some((k) => !RUN_FIELDS.has(k)) && (
                    <span className="logs-fields">
                      {Object.entries(e.fields).filter(([k]) => !RUN_FIELDS.has(k)).map(([k, v]) => (
                        <button key={k} type="button" className="logs-pill" title={`${k}=${v}\nClick: filter by it. Shift-click: leave it out.`} onClick={(ev) => add(k, v, ev.shiftKey)}>
                          <span className="logs-pill__k">{k}</span>={v.length > 60 ? `${v.slice(0, 60)}…` : v}
                        </button>
                      ))}
                    </span>
                  )}
                </td>
                <td><RawLogLink log={rawRef(e.area as RealLogArea, e.line)}>Line {e.line}</RawLogLink></td>
              </tr>
            ))}
          </tbody>
        </table>
        {error && <div className="logs-box__center"><div className="dc-error" role="alert">Could not load entries: {error} <button type="button" className="dc-btn dc-btn--sm" onClick={retry}>Retry</button></div></div>}
        {!error && !busy && rows.length === 0 && !syntax && <div className="logs-box__center"><p className="dc-empty">No entries match{q.trim() ? ' this search' : ''}.</p></div>}
      </ScrollList>
    </section>
  )
}

function AreaDetail({ source, stats: whole, range, params, setParam }: { source: LogsSource; stats: LogStats; range: LogRange; params: URLSearchParams; setParam: SetParam }) {
  // with a query the fold and links describe only the matching entries
  const stats = useMatchingStats(source, whole, range, queryOf(params))
  return (
    <>
      <section className="dc-card" data-assist-id="logs-chart" aria-labelledby="logs-chart">
        <div className="dc-card__head"><h2 className="dc-card__title" id="logs-chart">{stats.area}{stats.filtered ? ', matching the search' : ''}</h2></div>
        <div className="logs-foot">
          <RawLogLink log={rawRef(stats.area)}>Open raw file</RawLogLink>
          {source.urls && <a className="dc-link" href={source.urls.download(stats.area)} download>Download {stats.area}.log</a>}
          <span className="dc-faint">{stats.lines} lines in the file{stats.first_time && stats.last_time ? `, covering ${formatDateTime(stats.first_time)} to ${formatDateTime(stats.last_time)}` : ''}</span>
        </div>
        <ErrorsFold range={range} />
        {stats.top_messages.length > 0 && (
          <Fold className="logs-details" data-assist-id="logs-top-messages" title="Most frequent messages">
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Count</th><th scope="col">Level</th><th scope="col">Message</th><th scope="col">Last run</th><th scope="col">Last seen (UTC)</th><th scope="col">Raw file</th></tr></thead>
                <tbody>
                  {stats.top_messages.map((m) => (
                    <tr key={`${m.level}-${m.text}`}>
                      <td>{m.count}</td><td><span className={LEVEL_TAG[m.level]}>{m.level}</span></td>
                      <td className="logs-msg dc-mono">{m.text}</td><td className="logs-run-cell"><RunLabel {...m} areas={[stats.area]} /></td><td className="logs-time">{formatDateTime(m.last_time)}</td>
                      <td><RawLogLink log={rawRef(stats.area, m.line)}>Open raw, line {m.line}</RawLogLink></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Fold>
        )}
      </section>
      <EntriesTable key={stats.area} source={source} area={stats.area} params={params} setParam={setParam} />
    </>
  )
}

function LogsContext({ all, area, range, live }: { all: LogStats[]; area: RealLogArea; range: LogRange; live: boolean }) {
  const s = all.find((x) => x.area === area)
  usePageContext({
    tab: area,
    title: `Logs: ${area}`,
    context: {
      area,
      range: LOG_RANGE_LABEL[range],
      demo: !live,
      summary: s && { total: s.total, errors: s.counts.ERROR, warnings: s.counts.WARN, error_share: s.error_share, verdict: s.verdict, top_messages: s.top_messages.slice(0, 3).map((m) => ({ count: m.count, level: m.level, text: m.text })) },
      areas: all.map((x) => ({ area: x.area, total: x.total, errors: x.counts.ERROR })),
    },
  })
  return null
}

function Overview({ source, range }: { source: LogsSource; range: LogRange }) {
  const [params, setParams] = useSearchParams()
  const state = useAsync(() => Promise.all(source.areas.map((a) => source.stats(a, range))), [source, range])
  const runs = useAsync(() => source.runs(range), [source, range])
  useOnActivate(() => { state.reload(); runs.reload() })
  const setParam: SetParam = (k, v) => setParams(withParam(params, k, v), { replace: true })
  return (
    <AsyncView state={state}>
      {(all) => {
        const area = areaOf(params, source.areas, all)
        const stats = all.find((s) => s.area === area) ?? all[0]
        const pick = (a: RealLogArea) => setParams(withArea(params, a), { replace: true }) // the search and the range carry over
        return (
          <div className="dc-stack">
            <LogsContext all={all} area={area} range={range} live={source.live !== false} />
            <SummaryCards all={all} area={area} pick={pick} runs={runs.data ?? []} />
            {stats && <AreaDetail key={`${stats.area}-${range}`} source={source} stats={stats} range={range} params={params} setParam={setParam} />}
          </div>
        )
      }}
    </AsyncView>
  )
}

export default function Module() {
  const { source, status, recheck } = useLogsSource()
  const [params, setParams] = useSearchParams()
  const range = rangeOf(params)
  const setRange = (r: LogRange) => setParams(withRange(params, r), { replace: true })
  return (
    <ModulePage
      title="Logs"
      subtitle="What happened in each part of the system, with the raw file one click away."
      actions={
        <div className="dc-seg" data-assist-id="logs-range" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r} type="button" className="dc-seg__btn" aria-pressed={r === range} disabled={source?.live === false && r !== '24h'} onClick={() => setRange(r)}>{r === '24h' ? '24 h' : r === '7d' ? '7 d' : '30 d'}</button>
          ))}
        </div>
      }
    >
      {status === 'offline' && <><BackendOffline onRetry={recheck} /><p className="dc-faint">Showing the demo log files (24 hours only).</p></>}
      {!source ? <div className="dc-card dc-empty" role="status">Checking the backend...</div> : <Overview key={source.live ? 'live' : 'mock'} source={source} range={source.live ? range : '24h'} />}
    </ModulePage>
  )
}
