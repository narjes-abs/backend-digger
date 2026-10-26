import './overview.css'
import { usePageContext } from '../../assistant/page-context'
import { Link } from 'react-router-dom'
import { LineChart, Sparkline, StackedBar, StageStrip } from '../../../../components/charts'
import type { AttentionItem, OverviewData } from '../../../../api/dev-types'
import { formatAgo } from '../../../../api/dev-logic'
import { getAnalyticsOverview } from '../../../../api/dev-real'
import { AsyncView, Briefing, Delta, ModulePage, RawLogLink } from '../../components'
import { withAnswerKpis } from '../../../../api/answers-mock'
import { useLiveAnalytics } from '../../analytics-source'
import { useAsync } from '../../hooks'
import { worstArea } from './logic'
import { DEV_MODULES, modulePath } from '../../registry'

const SEVERITY: Record<AttentionItem['severity'], { label: string; cls: string }> = {
  bad: { label: 'Problem', cls: 'dc-tag dc-tag--bad' },
  warn: { label: 'Check', cls: 'dc-tag dc-tag--warn' },
  info: { label: 'Idea', cls: 'dc-tag' },
}

const ANSWER_KPIS = new Set<string>(['first_try_pass', 'retried', 'partial', 'thumbs_up'])

function moduleLabel(id: AttentionItem['module']): string {
  return DEV_MODULES.find((m) => m.id === id)?.label ?? id
}

function Content({ o, live }: { o: OverviewData; live?: boolean }) {
  const now = live ? new Date() : undefined // real data is read against the real clock, the mock against the mock clock
  usePageContext({
    tab: '',
    title: 'Overview',
    context: {
      live: !!live,
      kpis: o.kpis.map((k) => ({ id: k.id, label: k.label, value: k.value })),
      needs_attention: o.attention.slice(0, 5).map((a) => ({ severity: a.severity, text: a.text, module: a.module })),
      last_run: { files: o.last_run.files, failed: o.last_run.failed },
      errors_by_area: o.errors_by_area.slice(0, 8),
    },
  })
  const days = o.questions_per_day
  const total14 = days.reduce((s, d) => s + d.count, 0)
  return (
    <div className="dc-stack">
      <section className="dc-card" data-assist-id="overview-briefing" aria-labelledby="overview-briefing">
        <div className="dc-card__head">
          <h2 className="dc-card__title" id="overview-briefing">Briefing</h2>
          <span className="dc-faint">Updated {formatAgo(o.briefing.generated_at, now)}</span>
        </div>
        <Briefing lines={o.briefing.lines} />
      </section>

      <div className="dc-kpis" role="list" aria-label="Key numbers">
        {o.kpis.map((k) => (
          <div key={k.id} className="dc-kpi" role="listitem" data-assist-id={`kpi-${k.id.replace(/_/g, '-')}`}>
            <div className="dc-kpi__label">{k.label}</div>
            <div className="overview-kpi__row">
              <div className="dc-kpi__value">{k.value}</div>
              {k.trend && <div style={{ width: 70 }}><Sparkline values={k.trend} ariaLabel={`${k.label}, last 14 days`} /></div>}
            </div>
            {k.compare && <div className="overview-kpi__delta"><Delta current={k.raw} compare={k.compare} /> <span className="dc-kpi__hint">vs previous period</span></div>}
            {k.hint && <div className="dc-kpi__hint">{k.hint}</div>}
            {(k.module || k.log) && (
              <div className="overview-links">
                {k.module && <Link to={ANSWER_KPIS.has(k.id) ? `${modulePath(k.module)}?tab=answers` : modulePath(k.module)} className="dc-link">Open {moduleLabel(k.module)}</Link>}
                {k.log && <RawLogLink log={k.log} />}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="dc-grid" style={{ ['--dc-min' as string]: '340px' }}>
        <section className="dc-card" data-assist-id="overview-questions-chart" aria-labelledby="overview-q">
          <div className="dc-card__head">
            <h2 className="dc-card__title" id="overview-q">Questions per day</h2>
            <span className="dc-faint">{total14} in 14 days</span>
          </div>
          <LineChart
            title="Questions per day, last 14 days"
            desc="Number of questions asked in the chat each day over the last 14 days."
            labels={days.map((d) => d.date.slice(5))}
            series={[{ id: 'q', label: 'Questions', values: days.map((d) => d.count) }]}
            area
          />
          <RawLogLink log={{ area: 'api' }} />
        </section>

        <section className="dc-card" data-assist-id="overview-last-run" aria-labelledby="overview-run">
          <div className="dc-card__head">
            <h2 className="dc-card__title" id="overview-run">Last index run</h2>
            <span className="dc-faint">{o.last_run.started_at ? formatAgo(o.last_run.started_at, now) : ''}</span>
          </div>
          {o.last_run.stages.length === 0 ? (
            <p className="dc-empty">No index run yet.</p>
          ) : (
            <>
              <StageStrip title="Last index run by stage" desc={`${o.last_run.files} files, ${o.last_run.failed} failed`} stages={o.last_run.stages} />
              <p className="overview-note">{o.last_run.files} files, {o.last_run.failed} failed.</p>
            </>
          )}
          <div className="overview-links">
            <Link to={modulePath('ingest')} className="dc-link">Open Data sources</Link>
            <RawLogLink log={o.last_run.log} />
          </div>
        </section>

        <section className="dc-card" data-assist-id="overview-errors-chart" aria-labelledby="overview-err">
          <div className="dc-card__head"><h2 className="dc-card__title" id="overview-err">Errors by area, 7 days</h2></div>
          <StackedBar
            title="Errors and warnings by area, last 7 days"
            orientation="horizontal"
            labels={o.errors_by_area.map((e) => e.area)}
            series={[
              { id: 'errors', label: 'Errors', tone: 'bad', values: o.errors_by_area.map((e) => e.errors) },
              { id: 'warnings', label: 'Warnings', tone: 'warn', values: o.errors_by_area.map((e) => e.warnings) },
            ]}
          />
          {worstArea(o.errors_by_area) && <p className="overview-note">{worstArea(o.errors_by_area)}</p>}
          <div className="overview-links">
            <RawLogLink log={o.errors_log} />
            <Link to={modulePath('logs')} className="dc-link">Open Logs</Link>
          </div>
        </section>
      </div>

      <section className="dc-card" data-assist-id="overview-attention" aria-labelledby="overview-att">
        <div className="dc-card__head"><h2 className="dc-card__title" id="overview-att">Needs attention</h2></div>
        {o.attention.length === 0 ? (
          <p className="dc-empty">Nothing needs attention.</p>
        ) : (
          <ul className="overview-attention">
            {o.attention.map((a) => (
              <li key={a.id}>
                <span className={SEVERITY[a.severity].cls}>{SEVERITY[a.severity].label}</span>
                <span className="overview-attention__text">{a.text}</span>
                <span className="overview-attention__links">
                  <Link to={modulePath(a.module)} className="dc-link">Open {moduleLabel(a.module)}</Link>
                  {a.log && <RawLogLink log={a.log} />}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default function Module() {
  const live = useLiveAnalytics(getAnalyticsOverview, [])
  const mock = useAsync((c) => c.getOverview())
  return (
    <ModulePage title="Overview" subtitle="How the knowledge base is doing right now.">
      {!live.settled ? (
        <div className="dc-card dc-empty" role="status">Loading...</div>
      ) : live.data ? (
        <Content o={live.data} live />
      ) : (
        <>
          <p className="dc-card dc-empty" role="status">Showing demo data. {live.reason}</p>
          <AsyncView state={mock}>{(o) => <Content o={{ ...o, kpis: withAnswerKpis(o.kpis) }} />}</AsyncView>
        </>
      )}
    </ModulePage>
  )
}
