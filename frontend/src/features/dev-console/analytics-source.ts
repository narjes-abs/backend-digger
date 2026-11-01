import { useCallback, useEffect, useState } from 'react'
import { useBackendStatus } from './useBackendStatus'
import { useOnActivate } from './keep-alive'
import { useOnDataChanged } from './data-changed'

export interface LiveResult<T> {
  /** false until the backend check and (when online) the request are done */
  settled: boolean
  /** the real answer; undefined when the backend is offline or the request failed (callers then use the mock) */
  data: T | undefined
  /** why the real answer is missing, for a short notice */
  reason: string | undefined
}

/** Loads real analytics when the backend is online; otherwise settles with no data so the caller falls back to the mock. */
export function useLiveAnalytics<T>(load: () => Promise<T>, deps: unknown[]): LiveResult<T> {
  const { status } = useBackendStatus()
  const [res, setRes] = useState<{ key: string; data?: T; reason?: string }>()
  const key = `${status}|${JSON.stringify(deps)}`
  const [visit, setVisit] = useState(0)
  useOnDataChanged(useCallback(() => setVisit((v) => v + 1), [])) // a remove, merge or run elsewhere changed the numbers: reload now, even while this tab is hidden
  useOnActivate(() => setVisit((v) => v + 1)) // coming back to a kept-alive tab shows fresh numbers (the old ones stay until they arrive)
  useEffect(() => {
    if (status === 'checking') return
    if (status === 'offline') { setRes({ key, reason: 'The backend is not reachable.' }); return }
    let off = false
    load().then(
      (data) => { if (!off) setRes({ key, data }) },
      (err: unknown) => { if (!off) setRes({ key, reason: err instanceof Error ? err.message : String(err) }) },
    )
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visit])
  const fresh = res?.key === key
  return { settled: fresh, data: fresh ? res?.data : undefined, reason: fresh ? res?.reason : undefined }
}
