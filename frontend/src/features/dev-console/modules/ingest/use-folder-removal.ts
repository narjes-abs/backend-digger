import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { previewFolderRemoval, removeFolder } from '../../../../api/ingest-api'
import type { FolderRemovalPreview } from '../../../../api/ingest-api'
import { useJob } from '../../use-job'
import type { JobView } from '../../use-job'
import { removeReducer, settle } from './remove-source-logic'
import type { RemovePhase } from './remove-source-logic'

/** How often the page reloads its lists and map while the removal runs. */
export const PROGRESS_REFRESH_MS = 5000

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export interface FolderRemoval {
  /** the source being removed; none when no removal is in progress or shown */
  folder?: string
  /** bumps for every preview, so the dialog can reset its name field */
  attempt: number
  /** the dialog is visible; hiding it never stops the removal */
  open: boolean
  phase: RemovePhase
  jobView: JobView
  /** a removal is starting or running: one at a time */
  busy: boolean
  begin: (folder: string) => void
  start: (preview: FolderRemovalPreview) => void
  again: () => void
  /** hide the dialog; what is still unresolved (starting, running, a failed run) stays in the indicator, the rest is dropped */
  close: () => void
  reopen: () => void
  /** drop a finished or failed removal from the page */
  dismiss: () => void
}

/**
 * The state of the page's one folder removal, kept above the dialog so that polling and the periodic reload
 * go on when the dialog is closed. `reload` runs about every 5 seconds while the job runs, and once more when it ends.
 */
export function useFolderRemoval(reload: () => void): FolderRemoval {
  const [session, setSession] = useState<{ folder: string; attempt: number; open: boolean }>()
  const [base, dispatch] = useReducer(removeReducer, { kind: 'loading' } as RemovePhase)
  const jobView = useJob(base.kind === 'running' ? base.jobId : null)
  const phase = settle(base, jobView)
  const folder = session?.folder
  const attempt = session?.attempt ?? 0

  useEffect(() => {
    if (!folder) return
    let cancelled = false
    previewFolderRemoval(folder).then(
      (preview) => { if (!cancelled) dispatch({ type: 'preview', preview }) },
      (e: unknown) => { if (!cancelled) dispatch({ type: 'previewFailed', message: message(e) }) },
    )
    return () => { cancelled = true }
  }, [folder, attempt])

  const latest = useRef(reload)
  useEffect(() => { latest.current = reload })
  const running = phase.kind === 'running'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => latest.current(), PROGRESS_REFRESH_MS)
    return () => clearInterval(t)
  }, [running])
  const finished = phase.kind === 'done'
  const failedAfterStart = phase.kind === 'failed' && phase.ran // part of it may be gone
  useEffect(() => { if (finished || failedAfterStart) latest.current() }, [finished, failedAfterStart])

  const dismiss = useCallback(() => { setSession(undefined); dispatch({ type: 'retry' }) }, [])
  const begin = useCallback((next: string) => {
    dispatch({ type: 'retry' })
    setSession((s) => ({ folder: next, attempt: (s?.attempt ?? 0) + 1, open: true }))
  }, [])
  const again = useCallback(() => {
    dispatch({ type: 'retry' })
    setSession((s) => s && { ...s, attempt: s.attempt + 1 })
  }, [])
  const start = useCallback((preview: FolderRemovalPreview) => {
    if (!folder) return
    dispatch({ type: 'start' })
    removeFolder(folder, folder, preview).then(
      (r) => dispatch({ type: 'started', jobId: r.job_id }),
      (e: unknown) => dispatch({ type: 'startFailed', message: message(e) }),
    )
  }, [folder])
  const unresolved = phase.kind === 'starting' || phase.kind === 'running' || (phase.kind === 'failed' && phase.ran)
  const close = useCallback(() => {
    if (unresolved) setSession((s) => s && { ...s, open: false })
    else dismiss()
  }, [unresolved, dismiss])
  const reopen = useCallback(() => setSession((s) => s && { ...s, open: true }), [])

  return { folder, attempt, open: session?.open ?? false, phase, jobView, busy: phase.kind === 'starting' || phase.kind === 'running', begin, start, again, close, reopen, dismiss }
}
