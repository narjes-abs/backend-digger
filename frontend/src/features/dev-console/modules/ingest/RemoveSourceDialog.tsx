import type { ReactNode } from 'react'
import { Callout, ProgressBar, TypeToConfirmDialog } from '../../../../design-system'
import type { FolderRemovalPreview } from '../../../../api/ingest-api'
import type { JobView } from '../../use-job'
import { progressLine, removalLines, removedLine, testsetWarning } from './remove-source-logic'
import type { RemovePhase } from './remove-source-logic'
import './remove-source.css'

interface Props {
  /** the folder (source) to remove, as the chip names it */
  folder: string
  /** from `useFolderRemoval`: this dialog only shows its state. Closing it never stops the removal. */
  phase: RemovePhase
  jobView: JobView
  attempt: number
  onStart: (preview: FolderRemovalPreview) => void
  onAgain: () => void
  onClose: () => void
}

/** Remove a whole source: preview, type the name, background removal with progress. */
export function RemoveSourceDialog({ folder, phase, jobView, attempt, onStart, onAgain, onClose }: Props) {
  const lines = (p: FolderRemovalPreview) => <ul className="rs-list">{removalLines(p).map((l) => <li key={l.key}>{l.text}</li>)}</ul>
  const view = ((): { body: ReactNode; confirm?: { label: string; danger?: boolean; typed?: boolean; run: () => void }; closeLabel: string } => {
    switch (phase.kind) {
      case 'loading': return { body: <p role="status">Checking what would be removed...</p>, closeLabel: 'Cancel' }
      case 'starting': return { body: <p role="status">Starting the removal...</p>, closeLabel: 'Close' }
      case 'confirm': return {
        closeLabel: 'Cancel',
        confirm: { label: 'Remove everything', danger: true, typed: true, run: () => onStart(phase.preview) },
        body: (
          <>
            <p>This removes <strong>{folder}</strong> from the whole system, as if it had never been ingested:</p>
            {lines(phase.preview)}
            {phase.preview.testset_questions > 0 && <Callout tone="warn" compact role="note">{testsetWarning(phase.preview.testset_questions)}</Callout>}
            <p><strong>This cannot be undone.</strong> Logs, chat history and evaluation runs stay.</p>
          </>
        ),
      }
      case 'blocked': return {
        closeLabel: 'Close',
        confirm: { label: 'Check again', run: onAgain },
        body: (
          <>
            <Callout tone="bad" compact role="alert">Files of this source are being indexed right now: {phase.preview.indexing.join(', ') || 'a run is still going'}. Wait until indexing ends, then check again.</Callout>
            {lines(phase.preview)}
          </>
        ),
      }
      case 'running': {
        const job = jobView.kind === 'job' ? jobView.job : undefined
        const pollError = jobView.kind === 'unknown' ? undefined : jobView.error
        return {
          closeLabel: 'Close',
          body: (
            <>
              <ProgressBar label="Documents removed" value={job?.done ?? 0} max={job?.total ?? 0} detail={progressLine(job) ?? 'Queued'} />
              <p className="dc-muted">You can close this window. The removal keeps running in the background.</p>
              {pollError && <Callout tone="warn" compact role="note">Could not read the progress ({pollError}). Trying again.</Callout>}
            </>
          ),
        }
      }
      case 'done': return {
        closeLabel: 'Close',
        body: (
          <>
            <Callout tone="ok" compact role="status">{removedLine(folder, phase.preview, phase.job)}</Callout>
            <p className="dc-muted">The deploy seed is a snapshot: rebuild it with scripts/make-deploy-seed.sh before the next deploy.</p>
          </>
        ),
      }
      case 'failed': return {
        closeLabel: 'Close',
        confirm: { label: 'Run again', run: onAgain },
        body: (
          <>
            <Callout tone="bad" role="alert">{phase.message}</Callout>
            {phase.ran && <p className="dc-muted">Part of the source may already be gone. Running again checks what is left and asks you to confirm it.</p>}
          </>
        ),
      }
    }
  })()

  // keyed by the attempt: a new attempt starts with an empty name field
  return (
    <TypeToConfirmDialog key={attempt} open title={`Remove source "${folder}"`} expected={folder} requireTyping={view.confirm?.typed ?? false}
      danger={view.confirm?.danger} hideConfirm={!view.confirm} confirmLabel={view.confirm?.label} cancelLabel={view.closeLabel}
      onConfirm={() => view.confirm?.run()} onCancel={onClose}>
      {view.body}
    </TypeToConfirmDialog>
  )
}
