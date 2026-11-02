/** The phases of the "remove a source" dialog as one state machine, plus the wording of the counts. */
import type { FolderRemovalPreview, Job } from '../../../../api/ingest-api'
import type { JobView } from '../../use-job'

export type RemovePhase =
  | { kind: 'loading' }
  | { kind: 'confirm'; preview: FolderRemovalPreview }
  | { kind: 'blocked'; preview: FolderRemovalPreview }
  | { kind: 'starting'; preview: FolderRemovalPreview }
  | { kind: 'running'; preview: FolderRemovalPreview; jobId: string }
  | { kind: 'done'; preview: FolderRemovalPreview; job: Job }
  /** `ran`: the removal had started, so some of it may be gone already */
  | { kind: 'failed'; message: string; ran: boolean }

export type RemoveAction =
  | { type: 'preview'; preview: FolderRemovalPreview }
  | { type: 'previewFailed'; message: string }
  | { type: 'start' }
  | { type: 'started'; jobId: string }
  | { type: 'startFailed'; message: string }
  | { type: 'retry' }

export const UNKNOWN_JOB = 'The backend no longer knows this removal (it was probably restarted). Run it again: it continues with what is left.'

export function removeReducer(p: RemovePhase, a: RemoveAction): RemovePhase {
  switch (a.type) {
    case 'retry': return { kind: 'loading' }
    case 'preview': return p.kind === 'loading' ? { kind: a.preview.blocked ? 'blocked' : 'confirm', preview: a.preview } : p
    case 'previewFailed': return p.kind === 'loading' ? { kind: 'failed', message: a.message, ran: false } : p
    case 'start': return p.kind === 'confirm' ? { kind: 'starting', preview: p.preview } : p
    case 'started': return p.kind === 'starting' ? { kind: 'running', preview: p.preview, jobId: a.jobId } : p
    case 'startFailed': return p.kind === 'starting' ? { kind: 'failed', message: a.message, ran: false } : p
  }
}

/** The phase to show: a running removal follows what the job poll reports. */
export function settle(p: RemovePhase, view: JobView): RemovePhase {
  if (p.kind !== 'running') return p
  if (view.kind === 'unknown') return { kind: 'failed', message: UNKNOWN_JOB, ran: true }
  if (view.kind !== 'job') return p
  if (view.job.status === 'done') return { kind: 'done', preview: p.preview, job: view.job }
  if (view.job.status === 'failed') return { kind: 'failed', message: view.job.error ?? 'The removal failed.', ran: true }
  return p
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** One line per store, in the order the owner reads them. */
export function removalLines(p: FolderRemovalPreview): { key: string; text: string }[] {
  return [
    { key: 'documents', text: plural(p.documents, 'document', 'documents') },
    { key: 'chunks', text: plural(p.chunks, 'chunk', 'chunks') },
    { key: 'keyword_rows', text: plural(p.keyword_rows, 'keyword index row', 'keyword index rows') },
    { key: 'flags', text: plural(p.flags, 'flag', 'flags') },
    { key: 'errors', text: plural(p.errors, 'error record', 'error records') },
    { key: 'raw_files', text: plural(p.raw_files, 'raw original file', 'raw original files') },
    { key: 'failed_folders', text: plural(p.failed_folders, 'quarantine folder', 'quarantine folders') },
    { key: 'runs', text: plural(p.runs, 'run record', 'run records') },
  ]
}

export const testsetWarning = (n: number) => `${plural(n, 'test question', 'test questions')} in the evaluation test sets name this source. They are kept and will find nothing.`

/** The summary of a finished removal (the dialog and the page indicator say the same). */
export const removedLine = (folder: string, p: FolderRemovalPreview, job: Job) =>
  `Removed ${plural(p.documents, 'document', 'documents')} and ${plural(p.chunks, 'chunk', 'chunks')} of ${folder}.${job.message ? ` ${job.message}` : ''}`

/** The progress of a running removal in one line (`noun` after the total, e.g. "documents"), or undefined until the job answers. */
export const progressLine = (job: Job | undefined, noun = '') => job && `${job.done.toLocaleString('en')} of ${job.total.toLocaleString('en')}${noun ? ` ${noun}` : ''}${job.message ? `. ${job.message}` : ''}`
