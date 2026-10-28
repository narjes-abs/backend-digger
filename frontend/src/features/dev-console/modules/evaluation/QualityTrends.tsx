import { TrendChart } from '../../../../design-system'
import { TREND_METRICS, bestIndex, trendPoints } from './eval-logic'
import { formatScore } from '../../../../api/format'
import { metricInfo, metricLabel, metricStatus } from './metric-catalog'
import type { EvalRun } from './eval-types'
import './evaluation.css'

/** One small trend chart per metric, with the target line and the best run marked. */
export function QualityTrends({ runs }: { runs: EvalRun[] }) {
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
                <span className={`dc-tag ${metricStatus(m, last?.value) === 'good' ? 'dc-tag--ok' : metricStatus(m, last?.value) === 'bad' ? 'dc-tag--bad' : metricStatus(m, last?.value) === 'warn' ? 'dc-tag--warn' : ''}`} title={last?.value === null ? 'not measured in this run' : undefined}>latest {formatScore(last?.value)}</span>
              </div>
              <TrendChart points={pts} target={info?.good ?? 0.8} best={best} title={`${metricLabel(m)} per run`} />
              <p className="dc-faint">{best >= 0 ? `Best: ${formatScore(pts[best].value)} in "${pts[best].label}".` : 'Not measured in any run.'}</p>
            </section>
          )
        })}
      </div>
    </div>
  )
}
