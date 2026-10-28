import type { UsageSlice } from '../../../../api/analytics-types'
import { formatCount } from '../../../../api/format'
import type { LogRef } from '../../../../api/dev-types'
import { BarChart, Callout, Fold, LineChart, MetricRow, ScrollList, StackedBar, formatNumber } from '../../../../design-system'
import { RawLogLink } from '../../components'
import { Card, Grid } from './common'
import { Highlights, Tile } from './parts'
import { busiestPoint, costPerQuestion, formatMoney, formatMs, formatPct, localUsagePoints } from './aggregate'

export function Usage({ u, range }: { u: UsageSlice; range: string }) {
  const points = localUsagePoints(u.points)
  const best = busiestPoint(points)
  const labels = points.map((p) => p.label)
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
          <BarChart title={`Questions per bucket, ${range}`} data={points.map((p) => ({ label: p.label, value: p.questions }))} />
        </Card>
        <Card title="Tokens" log={agent}>
          <StackedBar title={`Tokens per bucket, ${range}`} labels={labels} series={[
            { id: 'in', label: 'Tokens in', values: points.map((p) => p.tokens_in) },
            { id: 'out', label: 'Tokens out', values: points.map((p) => p.tokens_out) },
          ]} valueFormat={formatNumber} />
        </Card>
        <Card title="Cost" log={agent}>
          <LineChart title={`Cost in dollars, ${range}`} labels={labels} series={[{ id: 'cost', label: 'Cost', values: points.map((p) => p.cost) }]} yFormat={(n) => formatMoney(n)} area />
        </Card>
        {u.tools && u.tools.length > 0 && (
          <Card title="Tool calls" log={agent}>
            <BarChart title="Calls per tool" orientation="horizontal" data={u.tools.map((t) => ({ label: t.tool, value: t.count, tone: t.failed ? 'warn' : 1 }))} />
            <Callout compact tone="info">Orange: the tool had failed calls.</Callout>
          </Card>
        )}
      </Grid>
      <Card title="Details" log={logUsage}>
        <Fold title={`By period (${points.length})`}>
          <ScrollList<UsageSlice['points'][number]> label="Usage by period" page={20} height={320} rows={points} rowKey={(p) => p.t} resetKey={range}
            caption={<caption className="dc-faint" style={{ textAlign: 'left', padding: '0 12px 8px' }}>{best ? `Busiest: ${best.label} with ${best.questions} questions.` : 'No data.'}</caption>}
            columns={[
              { key: 'period', header: 'Period', cell: (p) => p.label },
              { key: 'questions', header: 'Questions', className: 'overview-num', cell: (p) => p.questions },
              { key: 'in', header: 'Tokens in', className: 'overview-num', cell: (p) => formatCount(p.tokens_in) },
              { key: 'out', header: 'Tokens out', className: 'overview-num', cell: (p) => formatCount(p.tokens_out) },
              { key: 'cost', header: 'Cost', className: 'overview-num', cell: (p) => formatMoney(p.cost, 3) },
            ]} />
        </Fold>
        {u.tools && u.tools.length > 0 && (
          <Fold title={`By tool (${u.tools.length})`}>
            <ScrollList label="Usage by tool" page={20} height={320} rows={u.tools} rowKey={(t) => t.tool} resetKey={range}
              columns={[
                { key: 'tool', header: 'Tool', cell: (t) => t.tool },
                { key: 'calls', header: 'Calls', className: 'overview-num', cell: (t) => t.count },
                { key: 'failed', header: 'Failed', className: 'overview-num', cell: (t) => t.failed },
                { key: 'avg', header: 'Average time', className: 'overview-num', cell: (t) => formatMs(t.avg_ms) },
                { key: 'log', header: 'Log', cell: (t) => <RawLogLink log={{ area: 'agent', line: t.last_line }}>Open line {t.last_line}</RawLogLink> },
              ]} />
          </Fold>
        )}
      </Card>
    </div>
  )
}
