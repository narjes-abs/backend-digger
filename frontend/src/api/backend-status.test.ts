import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendLive, backendOfflineFallback, backendStartHint, clearWokeParam, ingestPageSource, isLocalHostname, pingBackend, shouldWakeRedirect, usesDemoData, wakeRedirect, wakeUrl, WAKE_STORAGE_KEY } from './backend-status'
import type { BackendStatus, WakeContext } from './backend-status'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('pingBackend', () => {
  it('asks /health and is true on an ok answer', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', f)
    expect(await pingBackend()).toBe(true)
    expect(String(f.mock.calls[0][0])).toMatch(/\/health$/)
  })
  it('is false on a bad status or an unreachable backend', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })))
    expect(await pingBackend()).toBe(false)
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')))
    expect(await pingBackend()).toBe(false)
  })
  it('gives up after the timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))))
    const p = pingBackend(undefined, 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await p).toBe(false)
  })
  it('stops when the caller aborts', async () => {
    vi.stubGlobal('fetch', (_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))))
    const ctl = new AbortController()
    const p = pingBackend(ctl.signal)
    ctl.abort()
    expect(await p).toBe(false)
  })
})

describe('what a status means for a screen', () => {
  const all: BackendStatus[] = ['checking', 'online', 'offline']
  it('with the real API on', () => {
    vi.stubEnv('VITE_DEV_API_MODE', 'real')
    expect(all.map(backendLive)).toEqual([false, true, false])
    expect(all.map(backendOfflineFallback)).toEqual([false, false, true])
    expect(all.map(usesDemoData)).toEqual([false, false, true])
  })
  it('with mocks forced, nothing is live and demo data always shows', () => {
    vi.stubEnv('VITE_DEV_API_MODE', 'mock')
    expect(all.map(backendLive)).toEqual([false, false, false])
    expect(all.map(backendOfflineFallback)).toEqual([false, false, false])
    expect(all.map(usesDemoData)).toEqual([true, true, true])
  })
})

describe('ingestPageSource', () => {
  it('is real by default and mock when mocks are forced', () => {
    vi.stubEnv('VITE_DEV_API_MODE', 'real')
    expect(ingestPageSource()).toBe('real')
    vi.stubEnv('VITE_DEV_API_MODE', 'mock')
    expect(ingestPageSource()).toBe('mock')
  })
})

describe('pingBackend slow signal', () => {
  const hang = (_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
  it('calls onSlow once when /health has not answered in time, and keeps waiting', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', hang)
    const onSlow = vi.fn()
    const p = pingBackend(undefined, 20000, onSlow, 3000)
    await vi.advanceTimersByTimeAsync(2999)
    expect(onSlow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onSlow).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(17000) // the 20 s timeout still applies
    expect(await p).toBe(false)
    expect(onSlow).toHaveBeenCalledTimes(1)
  })
  it('does not call onSlow when /health answers first', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })))
    const onSlow = vi.fn()
    expect(await pingBackend(undefined, 20000, onSlow, 3000)).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(onSlow).not.toHaveBeenCalled()
  })
})

describe('shouldWakeRedirect', () => {
  const live: WakeContext = { pageHost: 'app.example.com', search: '', alreadyRedirected: false, apiUrl: 'https://api.example.com' }
  it('redirects when slow on a live host', () => {
    expect(shouldWakeRedirect(true, live)).toBe(true)
    expect(shouldWakeRedirect(true, { ...live, search: '?tab=a' })).toBe(true)
  })
  it('does not redirect when /health was not slow', () => {
    expect(shouldWakeRedirect(false, live)).toBe(false)
  })
  it('does not redirect on localhost', () => {
    for (const pageHost of ['localhost', '127.0.0.1', '[::1]', 'LOCALHOST']) expect(shouldWakeRedirect(true, { ...live, pageHost })).toBe(false)
  })
  it('does not redirect when the page has just come back with woke=1', () => {
    expect(shouldWakeRedirect(true, { ...live, search: '?woke=1' })).toBe(false)
    expect(shouldWakeRedirect(true, { ...live, search: '?a=b&woke=1' })).toBe(false)
  })
  it('does not redirect twice in a session', () => {
    expect(shouldWakeRedirect(true, { ...live, alreadyRedirected: true })).toBe(false)
  })
  it('does not redirect when the backend itself is local or its address is unusable', () => {
    expect(shouldWakeRedirect(true, { ...live, apiUrl: 'http://localhost:8000' })).toBe(false)
    expect(shouldWakeRedirect(true, { ...live, apiUrl: 'not a url' })).toBe(false)
  })
})

describe('wake redirect in the browser', () => {
  const live: WakeContext = { pageHost: 'app.example.com', search: '', alreadyRedirected: false, apiUrl: 'https://api.example.com' }
  function fakeWindow(href: string) {
    const store = new Map<string, string>()
    const win = {
      location: { href, hostname: new URL(href).hostname, search: new URL(href).search, assign: vi.fn() },
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      history: { state: null, replaceState: vi.fn() },
    }
    vi.stubGlobal('window', win)
    return { win, store }
  }
  it('records the session first, then sends the window to /wake with the current page encoded', () => {
    vi.stubEnv('DEV', false)
    const { win, store } = fakeWindow('https://app.example.com/dev/pipeline?x=1')
    expect(wakeRedirect(live)).toBe(true)
    expect(store.has(WAKE_STORAGE_KEY)).toBe(true)
    expect(win.location.assign).toHaveBeenCalledWith(wakeUrl('https://api.example.com', 'https://app.example.com/dev/pipeline?x=1'))
    expect(wakeUrl('https://api.example.com', 'https://app.example.com/?a=b&c=d')).toBe('https://api.example.com/wake?return=https%3A%2F%2Fapp.example.com%2F%3Fa%3Db%26c%3Dd')
  })
  it('does nothing in dev builds or when the context says no', () => {
    const { win } = fakeWindow('https://app.example.com/')
    vi.stubEnv('DEV', true)
    expect(wakeRedirect(live)).toBe(false)
    vi.stubEnv('DEV', false)
    expect(wakeRedirect({ ...live, search: '?woke=1' })).toBe(false)
    expect(win.location.assign).not.toHaveBeenCalled()
  })
  it('strips woke=1 from the address and keeps the rest', () => {
    const { win } = fakeWindow('https://app.example.com/dev/x?a=b&woke=1#top')
    clearWokeParam()
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/dev/x?a=b#top')
  })
  it('leaves the address alone when there is no woke param', () => {
    const { win } = fakeWindow('https://app.example.com/dev/x?a=b')
    clearWokeParam()
    expect(win.history.replaceState).not.toHaveBeenCalled()
  })
})

describe('the start command', () => {
  it('shows only on the developer machine', () => {
    expect(backendStartHint('localhost')).toMatch(/uvicorn/)
    expect(backendStartHint('127.0.0.1')).toMatch(/uvicorn/)
    expect(backendStartHint('app.example.com')).toBeNull()
    expect(isLocalHostname('app.example.com')).toBe(false)
  })
})
