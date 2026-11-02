/** Is the developer backend reachable, and what that means for a screen. Pure helpers; the hook lives in the dev console. */
import { BACKEND_START_HINT, DEV_API_URL, devApiEnabled } from './dev-real'

export type BackendStatus = 'checking' | 'online' | 'offline'

/** After this long without an answer from /health, a live page hands the window to the backend's /wake (see `shouldWakeRedirect`). */
export const WAKE_AFTER_MS = 3000
/** sessionStorage key: set before the redirect, so a session sends the window to /wake at most once. */
export const WAKE_STORAGE_KEY = 'backend-digger:wake-redirected'
const WAKE_PARAM = 'woke'

/** True for the machine's own addresses: the developer's laptop, where the backend is started by hand. */
export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost')
}

/** What the page knows when /health is slow. */
export interface WakeContext {
  /** window.location.hostname */
  pageHost: string
  /** window.location.search */
  search: string
  /** a wake redirect was already recorded in this session */
  alreadyRedirected: boolean
  /** the backend address (DEV_API_URL) */
  apiUrl: string
}

/** Should the window be sent to the backend's /wake? Only when /health is slow, the page and the backend are both live
 * (not localhost), we have not just come back from /wake (`woke=1`), and this session has not been sent already. */
export function shouldWakeRedirect(slow: boolean, ctx: WakeContext): boolean {
  if (!slow || ctx.alreadyRedirected) return false
  if (isLocalHostname(ctx.pageHost)) return false
  if (new URLSearchParams(ctx.search).has(WAKE_PARAM)) return false
  try {
    return !isLocalHostname(new URL(ctx.apiUrl).hostname)
  } catch {
    return false
  }
}

/** Where /wake sends the browser back to: the current page. */
export function wakeUrl(apiUrl: string, returnTo: string): string {
  return `${apiUrl}/wake?return=${encodeURIComponent(returnTo)}`
}

function wakeAlreadyRedirected(): boolean {
  try { return window.sessionStorage.getItem(WAKE_STORAGE_KEY) !== null } catch { return false }
}

/** Reads the page's state now, before `clearWokeParam` removes `woke=1`. */
export function readWakeContext(): WakeContext {
  return { pageHost: window.location.hostname, search: window.location.search, alreadyRedirected: wakeAlreadyRedirected(), apiUrl: DEV_API_URL }
}

/** Sends the window to /wake when `shouldWakeRedirect` says so; the session is marked first, so it cannot loop. Returns whether it did. */
export function wakeRedirect(ctx: WakeContext): boolean {
  if (!shouldWakeRedirect(true, ctx) || import.meta.env.DEV) return false
  try { window.sessionStorage.setItem(WAKE_STORAGE_KEY, '1') } catch { return false } // cannot record it: do not risk a loop
  window.location.assign(wakeUrl(ctx.apiUrl, window.location.href))
  return true
}

/** Removes `woke=1` (added by /wake) from the address bar, keeping the rest of the URL. */
export function clearWokeParam(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has(WAKE_PARAM)) return
  url.searchParams.delete(WAKE_PARAM)
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

/** The command that starts the backend, only for a page on the developer's own machine; null on a live host. */
export function backendStartHint(pageHost: string = window.location.hostname): string | null {
  return isLocalHostname(pageHost) ? BACKEND_START_HINT : null
}

/** Asks GET /health once; false when it answers badly, is unreachable, takes longer than `timeoutMs`, or `signal` aborts.
 * The default allows a cold start of a scaled-to-zero backend (several seconds), so an idle live site is not shown as offline.
 * `onSlow` runs once if there is still no answer after `slowMs` (the check keeps waiting). */
export async function pingBackend(signal?: AbortSignal, timeoutMs = 20000, onSlow?: () => void, slowMs = WAKE_AFTER_MS): Promise<boolean> {
  const ctl = new AbortController()
  const abort = () => ctl.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, timeoutMs)
  const slowTimer = onSlow ? setTimeout(onSlow, slowMs) : undefined
  try {
    const res = await fetch(`${DEV_API_URL}/health`, { signal: ctl.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    clearTimeout(slowTimer)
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
