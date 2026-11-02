import './job-progress.css'
import type { ReactNode } from 'react'
import { StatusTag } from './StatusTag'
import { jobPercent, jobSentence, jobTagText } from './job-progress-logic'
import type { JobState } from './job-progress-logic'

export interface JobProgressProps {
  state: JobState
  total: number
  done: number
  failed: number
  left: number
  /** what failed and why; `count` is how many actions it stands for */
  failures?: ReadonlyArray<{ label: string; message: string; count?: number }>
  /** name of one unit, shown after the total ("1149 actions") */
  noun?: string
  /** short name of the job, before the status tag */
  title?: string
  /** buttons or links on the right (e.g. Dismiss once it is finished) */
  actions?: ReactNode
}

/** Progress of a background job: status tag, the plain sentence ("Queued 1149 - 320 done, 829 left"), a bar, and the failures when there are any. */
export function JobProgress({ state, total, done, failed, left, failures = [], noun, title, actions }: JobProgressProps) {
  const ended = state === 'done' || state === 'done_with_failures'
  const tone = state === 'done' ? 'ok' : state === 'done_with_failures' ? 'warn' : undefined
  return (
    <div className={`ds-job${ended ? ' ds-job--done' : ''}`} data-state={state}>
      <div className="ds-job__head">
        {title && <span className="ds-job__title">{title}</span>}
        <StatusTag tone={tone}>{jobTagText({ state, done, failed })}</StatusTag>
        {actions && <span className="ds-job__actions">{actions}</span>}
      </div>
      <p className="ds-job__text" role="status" aria-live="polite">{jobSentence({ state, total, done, failed, left, noun })}</p>
      <div className="ds-job__bar" role="progressbar" aria-label={title ?? 'Progress'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={jobPercent(done + failed, total)}>
        <div className="ds-job__fill" style={{ width: `${jobPercent(done, total)}%` }} />
        {failed > 0 && <div className="ds-job__fill ds-job__fill--failed" style={{ width: `${jobPercent(failed, total)}%` }} />}
      </div>
      {failures.length > 0 && (
        <ul className="ds-job__failures" aria-label="Failures">
          {failures.map((f) => <li key={`${f.label}|${f.message}`}>{f.label}: {f.message}{f.count && f.count > 1 ? ` (${f.count} failed)` : ''}</li>)}
        </ul>
      )}
    </div>
  )
}
