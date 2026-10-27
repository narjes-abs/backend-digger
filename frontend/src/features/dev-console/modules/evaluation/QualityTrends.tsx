import { formatDateTime } from '../../../../api/dev-logic'
import { ScrollList, useShown } from '../../components'
import { TrendChart } from '../../../../design-system'
import { TREND_METRICS, bestIndex, formatMetric, metricInfo, metricLabel, metricStatus, trendPoints } from './eval-logic'
import type { EvalRun } from './eval-types'
import './evaluation.css'

/** One small trend chart per metric, with the target line and the best run marked. */
export function QualityTrends({ runs }: { runs: EvalRun[] }) {
  const sorted = [...runs].sort((a, b) => b.started_at.localeCompare(a.started_at))
  const latest = sorted[0]
  const page = useShown(sorted.length, 25)
  return (
    <div className="dc-stack">
      <p className="eval-note" style={{ margin: 0 }}>From the evaluation runs, oldest to newest. Dashed line = target; the ringed point is the best run for that metric. Gaps mean the metric was not measured in that run.</p>
      <div className="eval-trends">
        {TREND_METRICS.map((m) => {
          const pts = trendPoints(runs, m)
          const best = bestIndex(pts)
          const info = metricInfo(m)
          const last = pts[pts.length - 1]
          return (
            <section key={m} className="dc-card" aria-label={`${metricLabel(m)} over runs`}>
              <div className="dc-card__head">
                <h3 className="dc-card__title">{metricLabel(m)}</h3>
                <span className={`dc-tag ${metricStatus(m, last?.value) === 'good' ? 'dc-tag--ok' : metricStatus(m, last?.value) === 'bad' ? 'dc-tag--bad' : metricStatus(m, last?.value) === 'warn' ? 'dc-tag--warn' : ''}`} title={last?.value === null ? 'not measured in this run' : undefined}>latest {formatMetric(last?.value)}</span>
              </div>
              <TrendChart points={pts} target={info?.good ?? 0.8} best={best} title={`${metricLabel(m)} per run`} />
              <p className="reports-note">{best >= 0 ? `Best: ${formatMetric(pts[best].value)} in "${pts[best].label}".` : 'Not measured in any run.'}</p>
            </section>
          )
        })}
      </div>
      <section className="dc-card" aria-label="Evaluation runs">
        <div className="dc-card__head"><h3 className="dc-card__title">Runs</h3></div>
        <ScrollList label="Runs" moreCount={page.moreCount} onMore={page.more}>
          <table className="dc-table">
            <thead><tr><th scope="col">Run</th><th scope="col">When</th>{TREND_METRICS.map((m) => <th key={m} scope="col" className="reports-num">{metricLabel(m)}</th>)}</tr></thead>
            <tbody>
              {sorted.slice(0, page.shown).map((r) => (
                <tr key={r.run_id}>
                  <td>{r.label || r.run_id}{r === latest ? ' (latest)' : ''}</td><td>{formatDateTime(r.started_at)}</td>
                  {TREND_METRICS.map((m) => { const v = trendPoints([r], m)[0]?.value ?? null; return <td key={m} className="reports-num" title={v === null ? 'not measured in this run' : undefined}>{formatMetric(v)}</td> })}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollList>
      </section>
    </div>
  )
}
