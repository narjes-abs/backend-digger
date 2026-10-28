import './errors-fold.css'
import type { ErrorsSlice } from '../../../../api/analytics-types'
import type { LogRange } from '../../../../api/dev-real'
import { formatAgo } from '../../../../api/dev-logic'
import { Fold, MetricRow, MetricTile, RunLabel, ScrollList, StackedBar } from '../../../../design-system'
import { RawLogLink, ReportSlice } from '../../components'

/** Readable names of the model uses (the backend's `use` keys); an unknown key is shown as it is. */
const USE_LABELS: Record<string, string> = {
  chat: 'User chat', crag: 'Corrective RAG', eval_answer: 'Evaluation answer', eval_judge: 'Evaluation judge', assistant: 'Assistant',
}

function Body({ e, now }: { e: ErrorsSlice; now?: Date }) {
  const f = e.fallbacks
  return (
    <div className="dc-stack">
      {f && (
        <MetricRow>
          <MetricTile label="Backup model used" value={f.count} tone={f.count ? 'warn' : 'ok'} data-assist-id="logs-backup-model"
            hint={f.count === 0 ? 'The main models answered every call in this period.' : f.by_use.map((u) => `${USE_LABELS[u.use] ?? u.use}: ${u.count}`).join(', ')}
            footer={f.last_log && <div className="errors-fold__link"><RawLogLink log={f.last_log} /></div>} />
        </MetricRow>
      )}
      {e.points && (
        <StackedBar title="Errors and warnings over time, all areas" labels={e.points.map((p) => p.label)} series={[
          { id: 'err', label: 'Errors', tone: 'bad', values: e.points.map((p) => p.errors) },
          { id: 'warn', label: 'Warnings', tone: 'warn', values: e.points.map((p) => p.warnings) },
        ]} />
      )}
      <ScrollList label="Errors by code" page={20} height={320} rows={e.by_code} rowKey={(c) => `${c.area}-${c.code}`} resetKey={e.by_code.length}
        columns={[
          { key: 'code', header: 'Code', cell: (c) => c.code },
          { key: 'area', header: 'Area', cell: (c) => c.area },
          { key: 'level', header: 'Level', cell: (c) => <span className={c.level === 'ERROR' ? 'dc-tag dc-tag--bad' : 'dc-tag dc-tag--warn'}>{c.level}</span> },
          { key: 'count', header: 'Count', className: 'errors-fold__num', cell: (c) => c.count },
          { key: 'run', header: 'Run', cell: (c) => <RunLabel {...c} areas={[c.area]} /> },
          { key: 'seen', header: 'Last seen', cell: (c) => formatAgo(c.last_seen, now) },
          { key: 'log', header: 'Log', cell: (c) => <RawLogLink log={c.log}>{c.log.line ? `Open line ${c.log.line}` : 'Open log'}</RawLogLink> },
        ]} />
    </div>
  )
}

/** Errors by code, errors over time and backup-model use for the chosen range, across all areas. */
export function ErrorsFold({ range }: { range: LogRange }) {
  return (
    <Fold className="logs-details" data-assist-id="logs-errors-fold" title="Errors by code and over time">
      <ReportSlice tab="errors" range={range}>
        {(e, live) => <Body e={e} now={live ? new Date() : undefined} />}
      </ReportSlice>
    </Fold>
  )
}
