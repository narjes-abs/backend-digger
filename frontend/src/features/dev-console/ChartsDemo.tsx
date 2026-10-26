import { BarChart, LineChart, Ring, Sparkline, StackedBar, StageStrip } from '../../components/charts'
import { AsyncView } from './components/AsyncView'
import { RawLogLink } from './components/RawLogLink'
import { useAsync } from './hooks'

/** Shell demo of the charts kit with mock data (shown in the overview placeholder). */
export function ChartsDemo() {
  const overview = useAsync((c) => c.getOverview())
  const logs = useAsync((c) => c.getLogIndex())
  return (
    <>
      <h2 className="dc-section">Charts kit demo</h2>
      <AsyncView state={overview}>
        {(o) => (
          <div className="dc-grid" style={{ ['--dc-min' as string]: '320px' }}>
            <section className="dc-card">
              <div className="dc-card__head"><h3 className="dc-card__title">Questions per day (LineChart)</h3></div>
              <LineChart title="Questions per day, last 14 days" labels={o.questions_per_day.map((d) => d.date.slice(5))} series={[{ id: 'q', label: 'Questions', values: o.questions_per_day.map((d) => d.count) }]} area />
            </section>
            <section className="dc-card">
              <div className="dc-card__head"><h3 className="dc-card__title">Errors by area (BarChart)</h3></div>
              <BarChart title="Errors by area" orientation="horizontal" data={o.errors_by_area.map((e) => ({ label: e.area, value: e.errors, tone: 'bad' }))} />
              <RawLogLink log={o.errors_log} />
            </section>
            <section className="dc-card">
              <div className="dc-card__head"><h3 className="dc-card__title">Last index run (StageStrip)</h3></div>
              <StageStrip title="Last index run by stage" stages={o.last_run.stages} />
              <RawLogLink log={o.last_run.log} />
            </section>
            <section className="dc-card">
              <div className="dc-card__head"><h3 className="dc-card__title">Documents by status (Ring)</h3></div>
              <Ring title="Documents by status" centerValue={o.kpis[0].value} centerLabel="documents" segments={[{ label: 'Indexed', value: o.kpis[0].raw - 3, tone: 'ok' }, { label: 'Failed', value: 3, tone: 'bad' }]} />
            </section>
            <section className="dc-card">
              <div className="dc-card__head"><h3 className="dc-card__title">KPI trend (Sparkline)</h3></div>
              {o.kpis.filter((k) => k.trend).map((k) => (
                <div key={k.id} className="dc-spark-row"><span>{k.label}</span><strong>{k.value}</strong><Sparkline values={k.trend ?? []} ariaLabel={`${k.label}, last 14 days`} /></div>
              ))}
            </section>
          </div>
        )}
      </AsyncView>
      <AsyncView state={logs}>
        {(areas) => (
          <section className="dc-card" style={{ marginTop: 16 }}>
            <div className="dc-card__head"><h3 className="dc-card__title">Events per hour, ingest log (StackedBar)</h3></div>
            <StackedBar title="Ingest log events per hour, last 24 hours" labels={areas[0].per_hour.map((h) => h.label)} series={[
              { id: 'info', label: 'Info', values: areas[0].per_hour.map((h) => h.info), tone: 1 },
              { id: 'warn', label: 'Warnings', values: areas[0].per_hour.map((h) => h.warn), tone: 'warn' },
              { id: 'error', label: 'Errors', values: areas[0].per_hour.map((h) => h.error), tone: 'bad' },
            ]} />
            <RawLogLink log={areas[0].briefing.log ?? { area: 'ingest' }} />
          </section>
        )}
      </AsyncView>
    </>
  )
}
