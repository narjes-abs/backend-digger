import { useEffect, useState } from 'react'
import { ApiError } from '../../api/dev-real'
import { getJob } from '../../api/ingest-api'
import type { Job } from '../../api/ingest-api'

/** `loading`: no answer yet. `unknown`: the backend has no such job (it restarted), so run the work again. `error` is the last failed poll; polling goes on. */
export type JobView =
  | { kind: 'loading'; error?: string }
  | { kind: 'job'; job: Job; error?: string }
  | { kind: 'unknown' }

const LOADING: JobView = { kind: 'loading' }

/** Polls `GET /jobs/{id}` every `intervalMs` until the job is done or failed, the id is null, or the component unmounts. */
export function useJob(jobId: string | null, { intervalMs = 1000 }: { intervalMs?: number } = {}): JobView {
  // the view is tagged with its job id, so a new id starts again from `loading` without a state reset in the effect
  const [tagged, setTagged] = useState<{ id: string | null; view: JobView }>({ id: null, view: LOADING })
  useEffect(() => {
    if (!jobId) return
    const setView = (next: JobView | ((v: JobView) => JobView)) => setTagged((t) => ({ id: jobId, view: typeof next === 'function' ? next(t.id === jobId ? t.view : LOADING) : next }))
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const job = await getJob(jobId)
        if (stopped) return
        setView({ kind: 'job', job })
        if (job.status !== 'running') return
      } catch (e) {
        if (stopped) return
        if (e instanceof ApiError && e.status === 404) { setView({ kind: 'unknown' }); return }
        const error = e instanceof Error ? e.message : 'The backend is not reachable.'
        setView((v) => (v.kind === 'unknown' ? v : { ...v, error }))
      }
      timer = setTimeout(() => void poll(), intervalMs)
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [jobId, intervalMs])
  return tagged.id === jobId ? tagged.view : LOADING
}
