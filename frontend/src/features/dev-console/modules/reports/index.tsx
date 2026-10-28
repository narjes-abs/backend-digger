import './reports.css'
import { usePageContext } from '../../assistant/page-context'
import { useId, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Link } from 'react-router-dom'
import type { AnalyticsTab, AnswersSlice, ErrorsSlice, FreshnessSlice, GapsSlice, UsageSlice } from '../../../../api/analytics-types'
import type { LogRef, ReportsData, TimeRange } from '../../../../api/dev-types'
import { getAnalyticsReport } from '../../../../api/dev-real'
import { formatDateTime, formatAgo } from '../../../../api/dev-logic'
import { BarChart, Callout, Fold, LineChart, MetricRow, ScrollList, StackedBar, formatNumber } from '../../../../design-system'
import { AsyncView, Briefing, ModulePage, RawLogLink } from '../../components'
import { useLiveAnalytics } from '../../analytics-source'
import { modulePath } from '../../registry'
import { Highlights, Tile } from './parts'
import { Answers } from './Answers'
import { mockAnswersReport } from '../../../../api/answers-mock'
import { useAsync } from '../../hooks'
import { QualityTrends } from '../evaluation/QualityTrends'
import { useLiveRuns } from '../evaluation/live-runs'
import { trendBriefing } from '../evaluation/eval-logic'
import { RANGES, busiestPoint, costPerQuestion, formatAge, formatMoney, formatMs, formatPct, isRange, sortByAge, sortGaps } from './aggregate'

const TABS = [
  { id: 'usage', label: 'Usage' },
  { id: 'quality', label: 'Quality' },
  { id: 'answers', label: 'Answer check' },
  { id: 'freshness', label: 'Freshness' },
  { id: 'errors', label: 'Errors' },
  { id: 'gaps', label: 'API gaps' },
] as const
type TabId = (typeof TABS)[number]['id']
function isTab(v: string | null): v is TabId {
  return TABS.some((t) => t.id === v)
}

function Card({ title, children, log }: { title: string; children: ReactNode; log?: LogRef }) {
  const id = useId()
  return (
    <section className="dc-card" aria-labelledby={id}>
      <div className="dc-card__head"><h3 className="dc-card__title" id={id}>{title}</h3></div>
      {children}
      {log && <div className="reports-foot"><RawLogLink log={log} /></div>}
    </section>
  )
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="dc-grid" style={{ ['--dc-min' as string]: '340px' }}>{children}</div>
}

function Usage({ u, range }: { u: UsageSlice; range: string }) {
  const best = busiestPoint(u.points)
  const labels = u.points.map((p) => p.label)
  const logUsage: LogRef = u.briefing.log ?? { area: 'agent' }
  const s = u.summary
  const agent: LogRef = { area: 'agent' }
  return (
    <div className="dc-stack">
      <MetricRow>
        <Tile label="Questions" value={u.totals.questions} hint={range} log={s ? logUsage : undefined} />
        {s && <Tile label="Answers with a source" value={formatPct(s.answers_with_source_pct)} hint={`${s.answers_with_source} of ${s.answers_looked_up} lookups`} log={agent} />}
        {s && <Tile label="Median answer time" value={formatMs(s.median_answer_ms)} log={agent} />}
        <Tile label="Tokens in / out" value={`${formatNumber(u.totals.tokens_in)} / ${formatNumber(u.totals.tokens_out)}`} log={s ? agent : undefined} />
        <Tile label="Cost" value={formatMoney(u.totals.cost)} hint={`${formatMoney(costPerQuestion(u.totals), costPerQuestion(u.totals) < 0.01 ? 4 : 3)} per question${u.totals.eval_turns ? `; ${u.totals.eval_turns} evaluation turns (${formatMoney(u.totals.eval_cost ?? 0)}) not counted` : ''}`} log={s ? agent : undefined} />
        {s && <Tile label="Failed answers" value={s.error_turns} tone={s.error_turns ? 'bad' : 'ok'} hint={s.blocked_turns ? `${s.blocked_turns} blocked by guards` : undefined} module="logs" log={agent} />}
      </MetricRow>
      <Highlights items={s?.highlights} />
      <Grid>
        <Card title="Questions" log={logUsage}>
          <BarChart title={`Questions per bucket, ${range}`} data={u.points.map((p) => ({ label: p.label, value: p.questions }))} />
        </Card>
        <Card title="Tokens" log={agent}>
          <StackedBar title={`Tokens per bucket, ${range}`} labels={labels} series={[
            { id: 'in', label: 'Tokens in', values: u.points.map((p) => p.tokens_in) },
            { id: 'out', label: 'Tokens out', values: u.points.map((p) => p.tokens_out) },
          ]} valueFormat={formatNumber} />
        </Card>
        <Card title="Cost" log={agent}>
          <LineChart title={`Cost in dollars, ${range}`} labels={labels} series={[{ id: 'cost', label: 'Cost', values: u.points.map((p) => p.cost) }]} yFormat={(n) => formatMoney(n)} area />
        </Card>
        {u.tools && u.tools.length > 0 && (
          <Card title="Tool calls" log={agent}>
            <BarChart title="Calls per tool" orientation="horizontal" data={u.tools.map((t) => ({ label: t.tool, value: t.count, tone: t.failed ? 'warn' : 1 }))} />
            <Callout compact tone="info">Orange: the tool had failed calls.</Callout>
          </Card>
        )}
      </Grid>
      <Card title="Details" log={logUsage}>
        <Fold title={`By period (${u.points.length})`}>
          <ScrollList<UsageSlice['points'][number]> label="Usage by period" page={20} height={320} plainWhenShort rows={u.points} rowKey={(p) => p.t} resetKey={range}
            caption={<caption className="dc-faint" style={{ textAlign: 'left', padding: '0 12px 8px' }}>{best ? `Busiest: ${best.label} with ${best.questions} questions.` : 'No data.'}</caption>}
            columns={[
              { key: 'period', header: 'Period', cell: (p) => p.label },
              { key: 'questions', header: 'Questions', className: 'reports-num', cell: (p) => p.questions },
              { key: 'in', header: 'Tokens in', className: 'reports-num', cell: (p) => p.tokens_in.toLocaleString('en-US') },
              { key: 'out', header: 'Tokens out', className: 'reports-num', cell: (p) => p.tokens_out.toLocaleString('en-US') },
              { key: 'cost', header: 'Cost', className: 'reports-num', cell: (p) => formatMoney(p.cost, 3) },
            ]} />
        </Fold>
        {u.tools && u.tools.length > 0 && (
          <Fold title={`By tool (${u.tools.length})`}>
            <ScrollList label="Usage by tool" page={20} height={320} plainWhenShort rows={u.tools} rowKey={(t) => t.tool} resetKey={range}
              columns={[
                { key: 'tool', header: 'Tool', cell: (t) => t.tool },
                { key: 'calls', header: 'Calls', className: 'reports-num', cell: (t) => t.count },
                { key: 'failed', header: 'Failed', className: 'reports-num', cell: (t) => t.failed },
                { key: 'avg', header: 'Average time', className: 'reports-num', cell: (t) => formatMs(t.avg_ms) },
                { key: 'log', header: 'Log', cell: (t) => <RawLogLink log={{ area: 'agent', line: t.last_line }}>Open line {t.last_line}</RawLogLink> },
              ]} />
          </Fold>
        )}
      </Card>
    </div>
  )
}

function Quality({ d, range }: { d: ReportsData; range: string }) {
  const q = d.quality
  const runs = q.test_runs
  return (
    <div className="dc-stack">
      <Grid>
        <Card title="Answers with a source (%)" log={q.briefing.log ?? { area: 'retrieval' }}>
          <LineChart title={`Share of answers with a source, ${range}`} labels={q.points.map((p) => p.label)} series={[{ id: 'pct', label: 'With a source', tone: 'ok', values: q.points.map((p) => p.pct) }]} yFormat={(n) => `${Math.round(n)}%`} area />
        </Card>
        <Card title="Test set hit rate over runs" log={{ area: 'retrieval' }}>
          <LineChart title="Test set hit rate per run" labels={runs.map((r) => r.run_id)} series={[{ id: 'hit', label: 'Hit rate', tone: 2, values: runs.map((r) => Math.round(r.hit_rate * 100)) }]} yFormat={(n) => `${Math.round(n)}%`} />
        </Card>
      </Grid>
      <Card title="Test runs" log={{ area: 'retrieval' }}>
        <ScrollList label="Test runs" page={20} height={320} plainWhenShort rows={[...runs].reverse()} rowKey={(r) => r.run_id} resetKey={runs.length}
          columns={[
            { key: 'run', header: 'Run', cell: (r) => r.run_id },
            { key: 'profile', header: 'Profile', cell: (r) => r.profile_id },
            { key: 'when', header: 'When', cell: (r) => formatDateTime(r.ran_at) },
            { key: 'hit', header: 'Hit rate', className: 'reports-num', cell: (r) => `${Math.round(r.hit_rate * 100)}%` },
          ]} />
      </Card>
    </div>
  )
}

function Freshness({ f }: { f: FreshnessSlice }) {
  const rows = sortByAge(f.sources)
  const s = f.summary
  const log = f.briefing.log ?? { area: 'ingest' as const }
  return (
    <div className="dc-stack">
      <MetricRow>
        <Tile label="Sources" value={s?.sources ?? rows.length} module="ingest" />
        <Tile label={s ? `Stale (> ${s.stale_days} days)` : 'Stale'} value={s?.stale ?? rows.filter((r) => r.stale).length} tone={(s?.stale ?? rows.filter((r) => r.stale).length) ? 'warn' : 'ok'} module="ingest" log={log} />
        {rows[0] && <Tile label="Oldest" value={formatAge(rows[0].age_days)} hint={rows[0].name} module="ingest" />}
        {rows.length > 1 && <Tile label="Freshest" value={formatAge(rows[rows.length - 1].age_days)} hint={rows[rows.length - 1].name} module="ingest" />}
      </MetricRow>
      <Highlights items={s?.highlights} />
      <Card title="Age per source (days)" log={log}>
        <BarChart title="Days since each source was last indexed" orientation="horizontal" data={rows.map((r) => ({ label: r.name, value: Math.round(r.age_days * 10) / 10, tone: r.stale ? 'warn' : 'ok' }))} />
      </Card>
      <Card title="Details" log={log}>
        <Fold title={`Sources (${rows.length})`}>
          <ScrollList label="Sources by age" page={20} height={320} plainWhenShort rows={rows} rowKey={(r) => r.source_id} resetKey={rows.length}
            columns={[
              { key: 'source', header: 'Source', cell: (r) => <Link to={modulePath('ingest')} className="dc-link">{r.name}</Link> },
              { key: 'indexed', header: 'Last indexed', cell: (r) => `${formatAge(r.age_days)}${r.age_days >= 1 ? ' ago' : ''}` },
              { key: 'status', header: 'Status', cell: (r) => <span className={r.stale ? 'dc-tag dc-tag--warn' : 'dc-tag dc-tag--ok'}>{r.stale ? 'Stale' : 'Fresh'}</span> },
            ]} />
        </Fold>
      </Card>
    </div>
  )
}

/** Readable names of the model uses (the backend's `use` keys); an unknown key is shown as it is. */
const USE_LABELS: Record<string, string> = {
  chat: 'User chat', crag: 'Corrective RAG', eval_answer: 'Evaluation answer', eval_judge: 'Evaluation judge', assistant: 'Assistant',
}

/** Backup model use: how often the main model's provider failed and the backup answered. */
function FallbackRow({ f }: { f: ErrorsSlice['fallbacks'] }) {
  if (!f) return null
  return (
    <MetricRow>
      <Tile label="Backup model used" value={f.count} tone={f.count ? 'warn' : 'ok'} log={f.last_log}
        hint={f.count === 0 ? 'The main models answered every call in this period.' : f.by_use.map((u) => `${USE_LABELS[u.use] ?? u.use}: ${u.count}`).join(', ')} />
    </MetricRow>
  )
}

function Errors({ e, now }: { e: ErrorsSlice; now?: Date }) {
  const s = e.summary
  const log = e.briefing.log ?? { area: 'ingest' as const }
  const n = (k: 'errors' | 'warnings') => e.by_area.reduce((sum, a) => sum + a[k], 0)
  return (
    <div className="dc-stack">
      <MetricRow>
        <Tile label="Errors" value={s?.errors ?? n('errors')} tone={(s?.errors ?? n('errors')) ? 'bad' : 'ok'} log={log} module="logs" />
        <Tile label="Warnings" value={s?.warnings ?? n('warnings')} tone={(s?.warnings ?? n('warnings')) ? 'warn' : 'ok'} module="logs" />
        {s?.worst_area && <Tile label="Worst area" value={s.worst_area} log={{ area: s.worst_area as LogRef['area'] }} />}
        {s?.top_code && <Tile label="Top cause" value={s.top_code.code} hint={`${s.top_code.count} times in ${s.top_code.area}`} log={s.top_code.log} />}
      </MetricRow>
      <Highlights items={s?.highlights} />
      <FallbackRow f={e.fallbacks} />
      <Grid>
        <Card title="Errors and warnings by area" log={log}>
          <StackedBar title="Errors and warnings by area" orientation="horizontal" labels={e.by_area.map((a) => a.area)} series={[
            { id: 'err', label: 'Errors', tone: 'bad', values: e.by_area.map((a) => a.errors) },
            { id: 'warn', label: 'Warnings', tone: 'warn', values: e.by_area.map((a) => a.warnings) },
          ]} />
        </Card>
        {e.points && (
          <Card title="Over time" log={log}>
            <StackedBar title="Errors and warnings per bucket" labels={e.points.map((p) => p.label)} series={[
              { id: 'err', label: 'Errors', tone: 'bad', values: e.points.map((p) => p.errors) },
              { id: 'warn', label: 'Warnings', tone: 'warn', values: e.points.map((p) => p.warnings) },
            ]} />
          </Card>
        )}
      </Grid>
      <Card title="Details">
        <Fold title={`By error code (${e.by_code.length})`}>
          <ScrollList label="Errors by code" page={20} height={320} plainWhenShort rows={e.by_code} rowKey={(c) => `${c.area}-${c.code}`} resetKey={e.by_code.length}
            columns={[
              { key: 'code', header: 'Code', cell: (c) => c.code },
              { key: 'area', header: 'Area', cell: (c) => c.area },
              { key: 'level', header: 'Level', cell: (c) => <span className={c.level === 'ERROR' ? 'dc-tag dc-tag--bad' : 'dc-tag dc-tag--warn'}>{c.level}</span> },
              { key: 'count', header: 'Count', className: 'reports-num', cell: (c) => c.count },
              { key: 'seen', header: 'Last seen', cell: (c) => formatAgo(c.last_seen, now) },
              { key: 'log', header: 'Log', cell: (c) => <RawLogLink log={c.log}>{c.log.line ? `Open line ${c.log.line}` : 'Open log'}</RawLogLink> },
            ]} />
        </Fold>
      </Card>
    </div>
  )
}

function Gaps({ g, now }: { g: GapsSlice; now?: Date }) {
  const rows = g.rows.some((r) => r.kind) ? [...g.rows].sort((a, b) => b.asked - a.asked) : sortGaps(g.rows)
  const missing = rows.filter((r) => !r.exists)
  const s = g.summary
  const log = g.briefing.log ?? { area: 'agent' as const }
  return (
    <div className="dc-stack">
      <MetricRow>
        <Tile label={s ? 'Unanswered requests' : 'Missing APIs'} value={s?.requests ?? missing.length} tone={(s?.requests ?? missing.length) ? 'warn' : 'ok'} log={s ? log : undefined} />
        {s && <Tile label="Different requests" value={s.distinct} />}
        {s && <Tile label="Suggested as missing" value={s.suggested} hint="agent called suggest_missing_api" log={{ area: 'agent' }} />}
        {s && <Tile label="Nothing found" value={s.no_match} hint="search or test question with no hit" log={{ area: 'retrieval' }} module="evaluation" />}
      </MetricRow>
      <Highlights items={s?.highlights} />
      <Card title="Most asked" log={log}>
        <BarChart title="Times each request was made (red = no such API in any source)" orientation="horizontal" data={rows.slice(0, 8).map((r) => ({ label: r.title.length > 40 ? `${r.title.slice(0, 39)}...` : r.title, value: r.asked, tone: r.exists ? 1 : 'bad' }))} />
        <Callout compact tone="info">{missing.length} of {rows.length} asked APIs are missing.</Callout>
      </Card>
      <Card title="Details" log={log}>
        <Fold title={`All requests (${rows.length})`}>
          <ScrollList label="All requests" page={20} height={320} plainWhenShort rows={rows} rowKey={(r) => r.api} resetKey={rows.length}
            columns={[
              { key: 'request', header: 'Request', cell: (r) => r.title },
              { key: 'asked', header: 'Asked', className: 'reports-num', cell: (r) => r.asked },
              { key: 'status', header: 'Status', cell: (r) => <span className={r.exists ? 'dc-tag dc-tag--ok' : 'dc-tag dc-tag--bad'}>{r.kind === 'no_match' ? 'Nothing found' : r.exists ? 'Exists' : 'Missing'}</span> },
              { key: 'seen', header: 'Seen in', cell: (r) => r.origins?.join(', ') ?? r.source ?? '-' },
              { key: 'last', header: 'Last asked', cell: (r) => r.last_asked ? formatAgo(r.last_asked, now) : '-' },
              { key: 'source', header: 'Source', cell: (r) => r.log ? <RawLogLink log={r.log}>{r.log.line ? `Open line ${r.log.line}` : 'Open log'}</RawLogLink> : r.run_id ? <Link to={modulePath('evaluation')} className="dc-link">Run {r.run_id}</Link> : '-' },
            ]} />
        </Fold>
      </Card>
    </div>
  )
}

/** The real analytics slice of a tab, or the mock slice when the backend is offline or fails (with a notice). */
function RealTab({ tab, range, rangeLabel, mock }: { tab: AnalyticsTab; range: TimeRange; rangeLabel: string; mock: ReportsData }) {
  const live = useLiveAnalytics(() => getAnalyticsReport(tab, range), [tab, range])
  if (!live.settled) return <div className="dc-card dc-empty" role="status">Loading...</div>
  const now = live.data ? new Date() : undefined
  const demo = !live.data && <p className="dc-card dc-empty reports-demo" role="status">Showing demo data. {live.reason}</p>
  if (tab === 'answers') {
    return <>{demo}<Answers a={(live.data as AnswersSlice | undefined) ?? mockAnswersReport(range)} range={rangeLabel} now={live.data ? new Date() : undefined} /></>
  }
  const slice = (live.data ?? { usage: mock.usage, freshness: mock.freshness, errors: mock.errors, gaps: mock.api_gaps }[tab]) as UsageSlice | FreshnessSlice | ErrorsSlice | GapsSlice
  return (
    <>
      {demo}
      <div className="reports-brief dc-card" data-assist-id="reports-briefing"><Briefing lines={[slice.briefing]} /></div>
      {tab === 'usage' && <Usage u={slice as UsageSlice} range={rangeLabel} />}
      {tab === 'freshness' && <Freshness f={slice as FreshnessSlice} />}
      {tab === 'errors' && <Errors e={slice as ErrorsSlice} now={now} />}
      {tab === 'gaps' && <Gaps g={slice as GapsSlice} now={now} />}
    </>
  )
}

export default function Module() {
  const [params, setParams] = useSearchParams()
  const rawTab = params.get('tab')
  const rawRange = params.get('range')
  const tab: TabId = isTab(rawTab) ? rawTab : 'usage'
  const range = isRange(rawRange) ? rawRange : '7d'
  const state = useAsync((c) => c.getReports(range), [range])
  // Quality shows real evaluation trends when the backend is up and has runs; otherwise the mock content below
  const liveRuns = useLiveRuns(tab === 'quality')
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    setParams(next, { replace: true })
  }
  const rangeLabel = RANGES.find((r) => r.id === range)?.label ?? range
  usePageContext({
    tab,
    title: TABS.find((t) => t.id === tab)?.label ?? tab,
    context: { range: rangeLabel, tab_briefing: tab === 'quality' ? undefined : (state.data ? ({ usage: state.data.usage, freshness: state.data.freshness, errors: state.data.errors, gaps: state.data.api_gaps } as Record<string, { briefing?: { text?: string } }>)[tab]?.briefing?.text : undefined), live_quality_runs: liveRuns ? liveRuns.length : undefined },
  })
  const rangeId = 'reports-range'
  return (
    <ModulePage
      title="Reports"
      subtitle="What people ask, how good the answers are, and what is missing."
      actions={
        <label className="reports-range" data-assist-id="reports-range" htmlFor={rangeId}>
          Time range
          <select id={rangeId} className="dc-input" value={range} onChange={(e) => set('range', e.target.value)}>
            {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
      }
    >
      <div className="dc-tabs" role="tablist" aria-label="Report">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`reports-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="reports-panel" tabIndex={tab === t.id ? 0 : -1} className="dc-tab" data-assist-id={`reports-tab-${t.id}`} onClick={() => set('tab', t.id)}
            onKeyDown={(e) => {
              const i = TABS.findIndex((x) => x.id === tab)
              if (e.key === 'ArrowRight') set('tab', TABS[(i + 1) % TABS.length].id)
              else if (e.key === 'ArrowLeft') set('tab', TABS[(i + TABS.length - 1) % TABS.length].id)
              else return
              e.preventDefault()
              requestAnimationFrame(() => document.getElementById(`reports-tab-${TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id}`)?.focus())
            }}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" data-assist-id="reports-panel" id="reports-panel" aria-labelledby={`reports-tab-${tab}`} aria-busy={state.loading}>
        <AsyncView state={state}>
          {(d) => {
            if (tab === 'quality' && liveRuns) {
              return (
                <>
                  <div className="reports-brief dc-card"><Briefing lines={[{ text: trendBriefing(liveRuns), module: 'evaluation' }]} /></div>
                  <QualityTrends runs={liveRuns} />
                </>
              )
            }
            if (tab === 'quality') {
              return (
                <>
                  <div className="reports-brief dc-card"><Briefing lines={[d.quality.briefing]} /></div>
                  <Quality d={d} range={rangeLabel.toLowerCase()} />
                </>
              )
            }
            return <RealTab tab={tab} range={range} rangeLabel={rangeLabel.toLowerCase()} mock={d} />
          }}
        </AsyncView>
      </div>
    </ModulePage>
  )
}
