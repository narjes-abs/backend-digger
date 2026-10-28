import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendLive, backendOfflineFallback, ingestPageSource, pingBackend, usesDemoData } from './backend-status'
import type { BackendStatus } from './backend-status'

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
