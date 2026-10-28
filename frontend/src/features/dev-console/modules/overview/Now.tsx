import { usePageContext } from '../../assistant/page-context'
import { Link } from 'react-router-dom'
import type { OverviewData } from '../../../../api/dev-types'
import { clockFor, formatAgo } from '../../../../api/dev-logic'
import { Callout, Delta, Fold, InfoIcon, LineChart, MetricRow, MetricTile, Sparkline, StageStrip } from '../../../../design-system'
import { Briefing, RawLogLink } from '../../components'
import { lastRunVerdict, overviewKpis, problemCounts } from './logic'
import { linkTarget, modulePath } from '../../registry'

const RUN_HELP = 'Each file goes through these stages when it is indexed: received, loaded, chunked, embedded, stored and saved. Green means every file passed that stage.'

/** The newest index run: one verdict line, the stages folded (open when one failed or is still going). */
function LastRun({ o, now }: { o: OverviewData; now?: Date }) {
  const r = o.last_run
  const v = lastRunVerdict(r.stages, r.files, r.failed)
  return (
    <section className="dc-card" data-assist-id="overview-last-run" aria-labelledby="overview-run">
      <div className="dc-card__head">
        <h2 className="dc-card__title" id="overview-run">Last index run <InfoIcon text={RUN_HELP} /></h2>
        <span className="dc-faint">{r.started_at ? formatAgo(r.started_at, now) : ''}</span>
      </div>
      {r.stages.length === 0 ? <p className="dc-empty">No index run yet.</p> : (
        <>
          <p className="overview-note">The newest indexing run of your data.</p>
          <Callout tone={v.tone} compact>{v.text}</Callout>
          <Fold title="Stages" open={v.needsLook}>
            <StageStrip title="Last index run by stage" desc={`${r.files} files, ${r.failed} failed`} stages={r.stages} />
          </Fold>
        </>
      )}
      <div className="overview-links">
        <Link to={modulePath('ingest')} className="dc-link">Open Data sources</Link>
        <RawLogLink log={r.log} />
      </div>
    </section>
  )
}

/** "Now": the briefing, the key numbers, questions per day, the last index run and one error line. */
export function Now({ o, live }: { o: OverviewData; live?: boolean }) {
  const now = clockFor(!!live)
  const problems = problemCounts(o.errors_by_area)
  usePageContext({
    tab: 'now',
    title: 'Overview: now',
    context: {
      live: !!live,
      kpis: overviewKpis(o.kpis).map((k) => ({ id: k.id, label: k.label, value: k.value })),
      last_run: { files: o.last_run.files, failed: o.last_run.failed },
      errors_7d: problems,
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

      <MetricRow className="overview-kpis" role="list" aria-label="Key numbers">
        {overviewKpis(o.kpis).map((k) => (
          <MetricTile key={k.id} role="listitem" data-assist-id={`kpi-${k.id.replace(/_/g, '-')}`} label={k.label}
            value={<div className="overview-kpi__row"><span>{k.value}</span>{k.trend && <div style={{ width: 70 }}><Sparkline values={k.trend} ariaLabel={`${k.label}, last 14 days`} /></div>}</div>}
            hint={k.hint}
            footer={k.module && <Link to={linkTarget(k.module, { kpiId: k.id }).to} className="dc-link">Open {linkTarget(k.module, { kpiId: k.id }).label}</Link>}>
            {k.compare && <div className="overview-kpi__delta"><Delta current={k.raw} compare={k.compare} /> <span className="dc-kpi__hint">vs previous period</span></div>}
          </MetricTile>
        ))}
      </MetricRow>

      <Callout tone={problems.errors ? 'bad' : 'ok'} data-assist-id="overview-errors" role="status">
        {problems.errors} {problems.errors === 1 ? 'error' : 'errors'} and {problems.warnings} {problems.warnings === 1 ? 'warning' : 'warnings'} in the last 7 days. A failed turn counts once here, while Logs lists its second warning line as well.{' '}
        <Link to={modulePath('logs')} className="dc-link">Open Logs</Link>
      </Callout>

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
          <Link to="/dev/overview?tab=usage" className="dc-link">Open Usage</Link>
        </section>

        <LastRun o={o} now={now} />
      </div>
    </div>
  )
}
