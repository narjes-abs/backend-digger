/** Is the developer backend reachable, and what that means for a screen. Pure helpers; the hook lives in the dev console. */
import { DEV_API_URL, devApiEnabled } from './dev-real'

export type BackendStatus = 'checking' | 'online' | 'offline'

/** Asks GET /health once; false when it answers badly, is unreachable, takes longer than `timeoutMs`, or `signal` aborts.
 * The default allows a cold start of a scaled-to-zero backend (several seconds), so an idle live site is not shown as offline. */
export async function pingBackend(signal?: AbortSignal, timeoutMs = 20000): Promise<boolean> {
  const ctl = new AbortController()
  const abort = () => ctl.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, timeoutMs)
  try {
    const res = await fetch(`${DEV_API_URL}/health`, { signal: ctl.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/** True when pages read real data: the real developer API is on and the backend answered. */
export function backendLive(status: BackendStatus): boolean {
  return devApiEnabled() && status === 'online'
}

/** True when the real API is wanted but the backend is offline, so pages show demo data and may say so. */
export function backendOfflineFallback(status: BackendStatus): boolean {
  return devApiEnabled() && status === 'offline'
}

/** True when pages must show demo data: the real API is off, or the backend is offline. */
export function usesDemoData(status: BackendStatus): boolean {
  return !devApiEnabled() || status === 'offline'
}

/** Which page the Data sources screen starts from: `real` (live data, with the offline fallback) or `mock` (the real API is off, so no backend is contacted). */
export function ingestPageSource(): 'real' | 'mock' {
  return devApiEnabled() ? 'real' : 'mock'
}
