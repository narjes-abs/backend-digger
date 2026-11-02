import { useEffect, useState } from 'react'
import { clearWokeParam, pingBackend, readWakeContext, wakeRedirect } from '../../api/backend-status'
import type { BackendStatus } from '../../api/backend-status'

/** Pings the backend once on mount; `recheck()` tries again. On a live host, a first check that is still waiting after
 * a few seconds sends the window to the backend's /wake (a cold start), which comes back with `woke=1`; this happens once per session. */
export function useBackendStatus(): { status: BackendStatus; recheck: () => void } {
  const [status, setStatus] = useState<BackendStatus>('checking')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    const ctl = new AbortController()
    const ctx = readWakeContext() // before woke=1 is removed from the address
    clearWokeParam()
    const onSlow = tick === 0 ? () => { if (!cancelled) wakeRedirect(ctx) } : undefined // the first check only
    pingBackend(ctl.signal, undefined, onSlow).then((ok) => { if (!cancelled) setStatus(ok ? 'online' : 'offline') })
    return () => { cancelled = true; ctl.abort() }
  }, [tick])
  return { status, recheck: () => { setStatus('checking'); setTick((t) => t + 1) } }
}
