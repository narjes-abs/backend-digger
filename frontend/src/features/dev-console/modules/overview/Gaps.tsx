import { Link } from 'react-router-dom'
import type { GapsSlice } from '../../../../api/analytics-types'
import { formatAgo } from '../../../../api/dev-logic'
import { BarChart, Callout, Fold, MetricRow, ScrollList } from '../../../../design-system'
import { RawLogLink } from '../../components'
import { modulePath } from '../../registry'
import { Card } from './common'
import { Highlights, Tile } from './parts'
import { sortGaps } from './aggregate'

export function Gaps({ g, now }: { g: GapsSlice; now?: Date }) {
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
          <ScrollList label="All requests" page={20} height={320} rows={rows} rowKey={(r) => r.api} resetKey={rows.length}
            columns={[
              { key: 'request', header: 'Request', cell: (r) => r.title },
              { key: 'asked', header: 'Asked', className: 'overview-num', cell: (r) => r.asked },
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
