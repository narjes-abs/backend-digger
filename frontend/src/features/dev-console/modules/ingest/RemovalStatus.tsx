import { Callout, ProgressBar } from '../../../../design-system'
import type { JobView } from '../../use-job'
import { progressLine, removedLine } from './remove-source-logic'
import type { RemovePhase } from './remove-source-logic'

interface Props {
  folder: string
  phase: RemovePhase
  jobView: JobView
  /** open the dialog again (live progress, or "Run again" after a failure) */
  onShow: () => void
  onDismiss: () => void
}

/** The removal as the page shows it while its dialog is closed: progress, then the summary or the failure. Not modal. */
export function RemovalStatus({ folder, phase, jobView, onShow, onDismiss }: Props) {
  const show = <button type="button" className="dc-btn dc-btn--sm" onClick={onShow}>{phase.kind === 'failed' ? 'Show details' : 'Show progress'}</button>
  const dismiss = <button type="button" className="dc-btn dc-btn--sm" onClick={onDismiss}>Dismiss</button>
  switch (phase.kind) {
    case 'running': {
      const job = jobView.kind === 'job' ? jobView.job : undefined
      const pollError = jobView.kind === 'unknown' ? undefined : jobView.error
      const detail = progressLine(job, 'documents') ?? 'Queued'
      return (
        <Callout tone="info" compact actions={show}>
          <ProgressBar label={`Removing ${folder}`} value={job?.done ?? 0} max={job?.total ?? 0} detail={pollError ? `${detail}. Could not read the progress (${pollError}). Trying again.` : detail} />
        </Callout>
      )
    }
    case 'done': return <Callout tone="ok" compact role="status" actions={dismiss}>{removedLine(folder, phase.preview, phase.job)}</Callout>
    case 'failed': return <Callout tone="bad" compact role="alert" actions={<>{show}{dismiss}</>}>{`${folder}: ${phase.message}`}</Callout>
    default: return <Callout tone="info" compact role="status" actions={show}>Starting the removal of {folder}...</Callout>
  }
}
