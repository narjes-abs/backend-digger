import { useId, type ReactNode } from 'react'
import { StackedBar } from '../../../../components/charts'
import type { AnswersSlice, FeedbackRow } from '../../../../api/analytics-types'
import type { LogRef } from '../../../../api/dev-types'
import { formatAgo } from '../../../../api/dev-logic'
import { CheckChip, RawLogLink } from '../../components'
import { Fold, Highlights, Tile } from './parts'
import { answerHighlights, answerMetrics, bestAndWorst, sortFeedback, sortReasons } from './answers-logic'

const agent: LogRef = { area: 'agent' }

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

function FeedbackItem({ f, now }: { f: FeedbackRow; now?: Date }) {
  return (
    <li data-rating={f.rating}>
      <div className="reports-feedback__head">
        <span className={f.rating === 'down' ? 'dc-tag dc-tag--bad' : 'dc-tag dc-tag--ok'}>{f.rating === 'down' ? 'Thumbs down' : 'Thumbs up'}</span>
        <span className="reports-feedback__q">{f.question}</span>
      </div>
      <div>{f.headline}</div>
      {f.comment && <div className="reports-feedback__comment">"{f.comment}"</div>}
      <div className="reports-feedback__meta">
        {f.check_status && <CheckChip status={f.check_status} />}
        {f.reasons.length > 0 && <span>Reasons: {f.reasons.join(', ')}</span>}
        {f.apis.map((a) => <code key={a} className="reports-code">{a}</code>)}
        <span>{formatAgo(f.created_at, now)}</span>
        <RawLogLink log={f.log}>Open raw log</RawLogLink>
      </div>
    </li>
  )
}

/** Answer check (corrective RAG): summary tiles first, then the chart, why checks failed, and the feedback list. */
export function Answers({ a, range, now }: { a: AnswersSlice; range: string; now?: Date }) {
  const metrics = answerMetrics(a)
  const { best, worst } = bestAndWorst(metrics)
  const labels = a.points.map((p) => p.label)
  const reasons = sortReasons(a.reasons)
  const feedback = sortFeedback(a.feedback)
  const down = feedback.filter((f) => f.rating === 'down').length
  const phaseTag = (p: string) => (p === 'retrieval' ? 'dc-tag dc-tag--warn' : p === 'generation' ? 'dc-tag dc-tag--bad' : 'dc-tag')
  return (
    <div className="dc-stack">
      {a.totals.checked === 0 && <p className="dc-card dc-empty" role="status">No answer was checked in this time range.</p>}
      <div className="dc-kpis" role="list" aria-label="Answer check numbers">
        {metrics.map((m) => (
          <div key={m.id} role="listitem" style={{ display: 'contents' }}>
            <Tile label={m.label} value={m.shown} raw={m.value} compare={m.compare} mark={best?.id === m.id ? 'best' : worst?.id === m.id ? 'worst' : undefined} hint={m.hint} log={agent} />
          </div>
        ))}
      </div>
      <Highlights items={answerHighlights(metrics)} />
      <Card title="Checks per period" log={agent}>
        <StackedBar
          title={`Answer check result per bucket, ${range}`}
          labels={labels}
          series={[
            { id: 'pass_first', label: 'Passed first try', tone: 'ok', values: a.points.map((p) => p.pass_first) },
            { id: 'retried', label: 'Retried', tone: 'warn', values: a.points.map((p) => p.retried) },
            { id: 'partial', label: 'Partial', tone: 'bad', values: a.points.map((p) => p.partial) },
            { id: 'skipped', label: 'Skipped', tone: 'muted', values: a.points.map((p) => p.skipped) },
          ]}
        />
      </Card>
      <Card title="Why checks failed" log={agent}>
        {reasons.length === 0 ? <p className="dc-empty">No check failed in this time range.</p> : (
          <div className="dc-table-wrap">
            <table className="dc-table">
              <thead><tr><th scope="col">Reason</th><th scope="col">Phase</th><th scope="col" className="reports-num">Count</th><th scope="col">Log</th></tr></thead>
              <tbody>
                {reasons.map((r) => (
                  <tr key={`${r.phase}-${r.reason}`}>
                    <td><code className="reports-code">{r.reason}</code></td>
                    <td><span className={phaseTag(r.phase)}>{r.phase}</span></td>
                    <td className="reports-num">{r.count}</td>
                    <td><RawLogLink log={r.log} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Feedback">
        {feedback.length === 0 ? <p className="dc-empty">No feedback in this time range.</p> : (
          <Fold title={`${feedback.length} rating${feedback.length === 1 ? '' : 's'}, ${down} thumbs down (thumbs down first)`} open={down > 0}>
            <ul className="reports-feedback">{feedback.map((f) => <FeedbackItem key={`${f.message_id}-${f.created_at}`} f={f} now={now} />)}</ul>
          </Fold>
        )}
      </Card>
    </div>
  )
}
