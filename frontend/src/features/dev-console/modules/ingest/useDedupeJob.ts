import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DedupeJobError, getActiveDedupeJob, getDedupeJob, startDedupeJob } from '../../../../api/ingest-api'
import type { DedupeItem, DedupeJob } from '../../../../api/ingest-api'
import { useModuleActive } from '../../keep-alive'

/** How often a queued or running job is asked for its progress. */
export const DEDUPE_POLL_MS = 5000
const STORAGE_KEY = 'dedupe-job-id'
const NO_IDS: ReadonlySet<string> = new Set()

export const dedupeJobEnded = (j: Pick<DedupeJob, 'state'>): boolean => j.state === 'done' || j.state === 'done_with_failures'
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const same = (a: DedupeJob, b: DedupeJob) => a.state === b.state && a.done === b.done && a.failed === b.failed && a.total === b.total

// the stored id lets a reloaded page pick the job up again; storage can be blocked (private mode), the job then just is not remembered
const stored = (): string | null => { try { return localStorage.getItem(STORAGE_KEY) } catch { return null } }
const store = (id: string | null) => { try { if (id) localStorage.setItem(STORAGE_KEY, id); else localStorage.removeItem(STORAGE_KEY) } catch { /* optional */ } }

interface Options {
  /** the counts moved while the job runs: reload what is cheap (the document list) */
  onProgress?: (job: DedupeJob) => void
  /** the job reached its end (or the backend lost it): reload everything, once per job */
  onFinished?: (job: DedupeJob | undefined) => void
}

/**
 * The one duplicates background job of the Data sources page: starts it, follows it every `DEDUPE_POLL_MS` while it is queued or running
 * (one request at a time, none while the console module is hidden, none after unmount), and picks it up again after a page reload.
 * `removedDocIds` / `removedChunkIds` are what the job has already deleted, so lists can drop those rows while it goes on.
 */
export function useDedupeJob({ onProgress, onFinished }: Options = {}) {
  const [job, setJob] = useState<DedupeJob>()
  const [error, setError] = useState<string>()
  const [liveId, setLiveId] = useState<string>() // the job this page has seen queued or running
  const shown = useModuleActive()
  const latest = useRef<DedupeJob>(undefined)
  const receivedAt = useRef(0)
  const callbacks = useRef({ onProgress, onFinished })
  useEffect(() => { callbacks.current = { onProgress, onFinished } })

  /** Take a fresh job state; tells the page when the counts moved and, once, when the job ended. */
  const receive = useCallback((next: DedupeJob) => {
    const prev = latest.current
    latest.current = next
    receivedAt.current = Date.now()
    store(next.id)
    setJob(next)
    if (!dedupeJobEnded(next)) setLiveId(next.id)
    if (!prev || prev.id !== next.id) return
    if (dedupeJobEnded(next) && !dedupeJobEnded(prev)) callbacks.current.onFinished?.(next)
    else if (!same(prev, next)) callbacks.current.onProgress?.(next)
  }, [])

  const forget = useCallback(() => { latest.current = undefined; store(null); setJob(undefined) }, [])

  // after a reload: the job that is running, else the one remembered (its final state is shown once; an unknown id is forgotten)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const active = await getActiveDedupeJob()
        if (cancelled) return
        if (active) { receive(active); return }
        const id = stored()
        if (!id) return
        try {
          const known = await getDedupeJob(id)
          if (!cancelled) receive(known)
        } catch (e) {
          if (!cancelled && e instanceof DedupeJobError && e.status === 404) store(null)
          else throw e
        }
      } catch (e) {
        if (!cancelled) setError(message(e))
      }
    })()
    return () => { cancelled = true }
  }, [receive])

  const id = job && !dedupeJobEnded(job) ? job.id : undefined
  useEffect(() => {
    if (!id || !shown) return // a hidden module stops asking; the loop starts again (at once when the last answer is old) when it is shown
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const next = await getDedupeJob(id)
        if (cancelled) return
        receive(next)
        setError(undefined)
      } catch (e) {
        if (cancelled) return
        if (e instanceof DedupeJobError && e.status === 404) { // the backend no longer knows it (restart): what it did stays done, so reload
          const lost = latest.current
          forget()
          setError('The duplicates job is no longer known to the backend (it may have restarted). The lists were reloaded.')
          callbacks.current.onFinished?.(lost)
          return
        }
        setError(message(e)) // try again on the next tick
      }
      if (!cancelled && latest.current && !dedupeJobEnded(latest.current)) timer = setTimeout(tick, DEDUPE_POLL_MS)
    }
    timer = setTimeout(tick, Math.max(0, DEDUPE_POLL_MS - (Date.now() - receivedAt.current)))
    return () => { cancelled = true; clearTimeout(timer) }
  }, [id, shown, receive, forget])

  /** Queue the work. Throws when the backend refuses; when a job is already running the page attaches to it (and the error still tells why nothing new started). */
  const start = useCallback(async (items: DedupeItem[]) => {
    setError(undefined)
    try {
      receive(await startDedupeJob(items))
    } catch (e) {
      if (e instanceof DedupeJobError && e.status === 409) {
        // the id comes in a response header that a cross-origin page may not be allowed to read: then ask for the active job
        try {
          const running = e.jobId ? await getDedupeJob(e.jobId) : await getActiveDedupeJob()
          if (running) receive(running)
        } catch { /* the message below is enough */ }
      }
      throw e
    }
  }, [receive])

  /** Close the box of a finished job. */
  const dismiss = useCallback(() => { if (latest.current && dedupeJobEnded(latest.current)) forget() }, [forget])

  // a job restored after a reload already finished: the lists are fresh, its ids must not hide rows that came back since
  const counted = job?.id === liveId ? job : undefined
  const removedDocIds = useMemo(() => (counted?.removed_doc_ids.length ? new Set(counted.removed_doc_ids) : NO_IDS), [counted])
  const removedChunkIds = useMemo(() => (counted?.removed_chunk_ids.length ? new Set(counted.removed_chunk_ids) : NO_IDS), [counted])
  return { job, start, dismiss, removedDocIds, removedChunkIds, active: !!id, error }
}
