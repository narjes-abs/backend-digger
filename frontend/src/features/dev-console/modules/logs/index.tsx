import './logs.css'
import { usePageContext } from '../../assistant/page-context'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { isRealLogArea, LOG_RANGE_LABEL, type LogEntryRow, type LogRange, type LogStats, type LogSummary, type RealLogArea } from '../../../../api/dev-real'
import type { BriefingLine, LogArea, LogLevel } from '../../../../api/dev-types'
import { formatDateTime } from '../../../../api/dev-logic'
import { AsyncView, BackendOffline, Briefing, ModulePage, RawLogLink } from '../../components'
import { useAsync } from '../../hooks'
import { bestAreas, defaultArea, formatShare, type BestAreas } from './logic'
import { tryParse } from './query-lang'
import { filterTerm, loadRecent, pushRecent, SAVED_QUERIES, saveRecent, summaryLine, toggleTerm, type FieldInfo, type SuggestContext } from './query-ui'
import { SearchBox } from './search-box'
import { useLogsSource, type EntriesQuery, type LogsSource } from './source'
import { Fold, LineChart, ScrollList, StackedBar } from '../../../../design-system'

const PAGE = 40
const LEVEL_TAG: Record<LogLevel, string> = { DEBUG: 'dc-tag', INFO: 'dc-tag', WARN: 'dc-tag dc-tag--warn', ERROR: 'dc-tag dc-tag--bad' }
const RANGES: LogRange[] = ['24h', '7d', '30d']
type SetParam = (k: string, v: string) => void

const rawRef = (area: RealLogArea, line?: number) => ({ area: area as LogArea, line }) // the viewer route also serves eval

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function briefingLines(all: LogStats[], best: BestAreas, range: LogRange): BriefingLine[] {
  const by = (a?: RealLogArea) => all.find((s) => s.area === a)
  const lines: BriefingLine[] = []
  const worst = by(best.mostErrors)
  if (worst) lines.push({ text: `Most errors: ${worst.area} with ${worst.counts.ERROR} (${LOG_RANGE_LABEL[range].toLowerCase()}).`, log: worst.first_error_line ? rawRef(worst.area, worst.first_error_line) : undefined })
  const share = by(best.highestShare)
  if (share && share.area !== worst?.area) lines.push({ text: `Highest error share: ${share.area} at ${formatShare(share.error_share)} of its events.` })
  const busy = by(best.busiest)
  if (busy) lines.push({ text: `Busiest: ${busy.area} with ${busy.total} events.` })
  if (!worst) lines.unshift({ text: `No errors in any area in the ${LOG_RANGE_LABEL[range].toLowerCase()}.` })
  return lines
}

function SummaryCards({ all, best, area, range, pick }: { all: LogStats[]; best: BestAreas; area: RealLogArea; range: LogRange; pick: (a: RealLogArea) => void }) {
  const unit = all[0]?.unit === 'day' ? 'day' : 'hour'
  return (
    <section className="dc-card" data-assist-id="logs-summary" aria-labelledby="logs-summary">
      <div className="dc-card__head"><h2 className="dc-card__title" id="logs-summary">Summary, {LOG_RANGE_LABEL[range].toLowerCase()}</h2></div>
      <Briefing lines={briefingLines(all, best, range)} />
      <div className="dc-grid logs-cards" style={{ ['--dc-min' as string]: '230px' }}>
        {all.map((s) => (
          <button key={s.area} type="button" data-assist-id={`logs-area-${s.area}`} className={`logs-card${s.area === area ? ' is-active' : ''}`} aria-pressed={s.area === area} onClick={() => pick(s.area)}>
            <span className="logs-card__head">
              <strong>{s.area}</strong>
              {best.mostErrors === s.area && <span className="dc-tag dc-tag--bad">most errors</span>}
              {best.highestShare === s.area && best.highestShare !== best.mostErrors && <span className="dc-tag dc-tag--warn">highest share</span>}
            </span>
            <span className="logs-card__verdict">{s.verdict}</span>
            <dl className="logs-card__facts">
              <div><dt>Lines</dt><dd>{s.lines}</dd></div>
              <div><dt>Errors</dt><dd className={s.counts.ERROR ? 'logs-bad' : undefined}>{s.counts.ERROR}</dd></div>
              <div><dt>Error share</dt><dd>{formatShare(s.error_share)}</dd></div>
              <div><dt>Busiest {unit}</dt><dd>{s.busiest ? `${s.busiest.label} (${s.busiest.events})` : '-'}</dd></div>
            </dl>
          </button>
        ))}
      </div>
    </section>
  )
}

const SKELETON_ROWS = 9

function EntriesTable({ source, area, params, setParam }: { source: LogsSource; area: RealLogArea; params: URLSearchParams; setParam: SetParam }) {
  const q = params.get('q') ?? ''
  const all = params.get('all') === '1'
  const [draft, setDraft] = useState(q)
  const debounced = useDebounced(draft)
  const [rows, setRows] = useState<LogEntryRow[]>([])
  const [total, setTotal] = useState(0)
  const [summary, setSummary] = useState<LogSummary>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string>()
  const [tick, setTick] = useState(0)
  const [fields, setFields] = useState<FieldInfo[]>([])
  const [recent, setRecent] = useState(loadRecent)
  const syntax = useMemo(() => tryParse(q).error, [q])
  const ctx = useMemo<SuggestContext>(() => ({ fields, areas: source.areas, recent, examples: SAVED_QUERIES }), [fields, source.areas, recent])
  const run = (offset: number) => (all ? source.search : (p: EntriesQuery) => source.entries(area, p))({ q, limit: PAGE, offset })

  // the text box is instant; the address bar (and so every fetch) follows after a short pause
  useEffect(() => { if (debounced !== q) setParam('q', debounced) }, [debounced]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let cancelled = false
    source.fields(area, 'all').then((f) => { if (!cancelled) setFields(f.fields) }, () => { if (!cancelled) setFields([]) })
    return () => { cancelled = true }
  }, [source, area])

  useEffect(() => {
    if (syntax) return // the search box says what is wrong; do not send a query the server would refuse
    let cancelled = false
    setBusy(true)
    run(0).then(
      (p) => { if (!cancelled) { setRows(p.entries); setTotal(p.total); setSummary(p.summary); setError(undefined); setBusy(false) } },
      (e: unknown) => { if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setBusy(false) } },
    )
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, area, q, all, tick, !!syntax])

  function more() {
    setBusy(true)
    run(rows.length).then(
      (p) => { setRows((r) => [...r, ...p.entries]); setTotal(p.total); setSummary(p.summary); setBusy(false) },
      (e: unknown) => { setError(e instanceof Error ? e.message : String(e)); setBusy(false) },
    )
  }
  function commit(v: string) {
    const next = pushRecent(recent, v)
    setRecent(next)
    saveRecent(next)
  }
  const add = (field: string, value: string, exclude = false) => setDraft((d) => toggleTerm(d, filterTerm(field, value, exclude)))
  const loading = busy && rows.length === 0 && !error
  const summaryText = syntax ? 'Fix the underlined part to search.' : loading ? 'Searching...' : error ? '' : summary ? summaryLine(summary) : `${total} ${total === 1 ? 'entry matches' : 'entries match'}`
  const oldBackend = !busy && !error && !!q.trim() && !summary

  return (
    <section className="dc-card" data-assist-id="logs-entries" aria-labelledby="logs-entries">
      <div className="dc-card__head"><h2 className="dc-card__title" id="logs-entries">Latest entries</h2></div>
      <form className="logs-filters" data-assist-id="logs-filters" role="search" aria-label="Filter entries" onSubmit={(e) => e.preventDefault()}>
        <SearchBox value={draft} onChange={setDraft} onCommit={commit} ctx={ctx} />
        <label className="logs-all"><input type="checkbox" checked={all} onChange={(e) => setParam('all', e.target.checked ? '1' : '')} /> All areas</label>
      </form>
      <div className="logs-meta" role="status" aria-live="polite">
        <span>{summaryText}</span>
        {!syntax && !error && summary && rows.length < total && <span className="dc-faint">showing {rows.length}</span>}
        {oldBackend && <span className="dc-faint">The backend looks older than this page and may ignore the search: restart it.</span>}
      </div>
      <ScrollList label="Log entries" busy={busy} resetKey={`${area}|${q}|${all}|${tick}`} moreCount={error ? 0 : Math.max(0, Math.min(PAGE, total - rows.length))} onMore={more}>
        <table className="dc-table logs-table" data-assist-id="logs-table">
          <thead><tr><th scope="col">Time (UTC)</th>{all && <th scope="col">Area</th>}<th scope="col">Level</th><th scope="col">Message</th><th scope="col">Raw</th></tr></thead>
          <tbody>
            {loading ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <tr key={i} className="logs-skel-row" aria-hidden="true">
                <td><span className="logs-skel" style={{ width: 120 }} /></td>{all && <td><span className="logs-skel" style={{ width: 56 }} /></td>}<td><span className="logs-skel" style={{ width: 44 }} /></td>
                <td><span className="logs-skel" style={{ width: `${60 + ((i * 17) % 35)}%` }} /></td><td><span className="logs-skel" style={{ width: 40 }} /></td>
              </tr>
            )) : error ? null : rows.map((e) => (
              <tr key={`${e.area}-${e.line}`}>
                <td className="logs-time">{formatDateTime(e.time)}</td>
                {all && <td><button type="button" className="logs-pill" title={`Filter by area ${e.area}`} onClick={(ev) => add('area', e.area, ev.shiftKey)}>{e.area}</button></td>}
                <td><button type="button" className={`${LEVEL_TAG[e.level]} logs-tagbtn`} title={`Filter by level ${e.level} (Shift: leave out)`} onClick={(ev) => add('level', e.level.toLowerCase(), ev.shiftKey)}>{e.level}</button></td>
                <td className="logs-msg dc-mono">
                  <span>{e.text}</span>
                  {Object.keys(e.fields).length > 0 && (
                    <span className="logs-fields">
                      {Object.entries(e.fields).map(([k, v]) => (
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
        {error && <div className="logs-box__center"><div className="dc-error" role="alert">Could not load entries: {error} <button type="button" className="dc-btn dc-btn--sm" onClick={() => setTick((t) => t + 1)}>Retry</button></div></div>}
        {!error && !busy && rows.length === 0 && !syntax && <div className="logs-box__center"><p className="dc-empty">No entries match{q.trim() ? ' this search' : ''}.</p></div>}
      </ScrollList>
    </section>
  )
}

function AreaDetail({ source, stats: whole, range, params, setParam }: { source: LogsSource; stats: LogStats; range: LogRange; params: URLSearchParams; setParam: SetParam }) {
  // the chart follows the search box: with a query it shows only the matching entries
  const q = params.get('q') ?? ''
  const [matching, setMatching] = useState<LogStats>()
  const valid = !!q.trim() && !tryParse(q).error
  useEffect(() => {
    if (!valid) { setMatching(undefined); return }
    let cancelled = false
    source.stats(whole.area, range, q).then((s) => { if (!cancelled) setMatching(s) }, () => { if (!cancelled) setMatching(undefined) })
    return () => { cancelled = true }
  }, [source, whole.area, range, q, valid])
  const stats = valid && matching ? matching : whole
  const unit = stats.unit
  const labels = stats.buckets.map((b) => b.label)
  const title = unit === 'hour' ? 'Events per hour' : 'Events per day'
  return (
    <>
      <section className="dc-card" data-assist-id="logs-chart" aria-labelledby="logs-chart">
        <div className="dc-card__head">
          <h2 className="dc-card__title" id="logs-chart">{stats.area}: {title.toLowerCase()}, {LOG_RANGE_LABEL[range].toLowerCase()}{stats.filtered ? ', matching the search' : ''}</h2>
          <span className="dc-faint">{stats.total} {stats.filtered ? 'matching events' : 'events'}, {formatShare(stats.problem_share)} warnings or errors</span>
        </div>
        <StackedBar
          title={`${stats.area} ${title.toLowerCase()}`}
          desc="Events split into info, warning and error entries."
          labels={labels}
          series={[
            { id: 'info', label: 'Info', tone: 2, values: stats.buckets.map((b) => b.info) },
            { id: 'warn', label: 'Warnings', tone: 'warn', values: stats.buckets.map((b) => b.warn) },
            { id: 'error', label: 'Errors', tone: 'bad', values: stats.buckets.map((b) => b.error) },
          ]}
        />
        <h3 className="logs-sub">Error share per {unit}</h3>
        <LineChart
          title={`${stats.area} error share per ${unit}`}
          desc="Percentage of events that were errors in each bucket."
          labels={labels}
          height={110}
          yFormat={(n) => `${n}%`}
          series={[{ id: 'share', label: 'Error share', tone: 'bad', values: stats.buckets.map((b) => b.error_share) }]}
        />
        <div className="logs-foot">
          <RawLogLink log={rawRef(stats.area)}>Open raw file</RawLogLink>
          {source.urls && <a className="dc-link" href={source.urls.download(stats.area)} download>Download {stats.area}.log</a>}
          <span className="dc-faint">{stats.lines} lines in the file{stats.first_time && stats.last_time ? `, covering ${formatDateTime(stats.first_time)} to ${formatDateTime(stats.last_time)}` : ''}</span>
        </div>
        {stats.top_messages.length > 0 && (
          <Fold className="logs-details" data-assist-id="logs-top-messages" title="Most frequent messages">
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Count</th><th scope="col">Level</th><th scope="col">Message</th><th scope="col">Last seen (UTC)</th><th scope="col">Raw file</th></tr></thead>
                <tbody>
                  {stats.top_messages.map((m) => (
                    <tr key={`${m.level}-${m.text}`}>
                      <td>{m.count}</td><td><span className={LEVEL_TAG[m.level]}>{m.level}</span></td>
                      <td className="logs-msg dc-mono">{m.text}</td><td className="logs-time">{formatDateTime(m.last_time)}</td>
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
  const setParam: SetParam = (k, v) => {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v)
    else next.delete(k)
    setParams(next, { replace: true })
  }
  return (
    <AsyncView state={state}>
      {(all) => {
        const raw = params.get('area') ?? undefined
        const area = isRealLogArea(raw) && source.areas.includes(raw) ? raw : defaultArea(all) ?? source.areas[0]
        const stats = all.find((s) => s.area === area) ?? all[0]
        const pick = (a: RealLogArea) => {
          // the search carries over to the other area; the range stays too
          const next = new URLSearchParams()
          next.set('area', a)
          for (const k of ['range', 'q', 'all']) if (params.get(k)) next.set(k, params.get(k) as string)
          setParams(next, { replace: true })
        }
        return (
          <div className="dc-stack">
            <LogsContext all={all} area={area} range={range} live={source.live !== false} />
            <SummaryCards all={all} best={bestAreas(all)} area={area} range={range} pick={pick} />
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
  const rr = params.get('range')
  const range: LogRange = rr === '7d' || rr === '30d' ? rr : '24h'
  const setRange = (r: LogRange) => {
    const next = new URLSearchParams(params)
    if (r === '24h') next.delete('range')
    else next.set('range', r)
    setParams(next, { replace: true })
  }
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
