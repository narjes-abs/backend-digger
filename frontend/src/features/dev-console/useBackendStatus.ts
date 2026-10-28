import { useEffect, useState } from 'react'
import { pingBackend } from '../../api/backend-status'
import type { BackendStatus } from '../../api/backend-status'

/** Pings the backend once on mount; `recheck()` tries again. */
export function useBackendStatus(): { status: BackendStatus; recheck: () => void } {
  const [status, setStatus] = useState<BackendStatus>('checking')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    const ctl = new AbortController()
    pingBackend(ctl.signal).then((ok) => { if (!cancelled) setStatus(ok ? 'online' : 'offline') })
    return () => { cancelled = true; ctl.abort() }
  }, [tick])
  return { status, recheck: () => { setStatus('checking'); setTick((t) => t + 1) } }
}
