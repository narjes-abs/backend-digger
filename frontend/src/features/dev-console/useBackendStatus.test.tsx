// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBackendStatus } from './useBackendStatus'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useBackendStatus', () => {
  it('starts as checking, then online when /health answers ok', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })))
    const { result } = renderHook(() => useBackendStatus())
    expect(result.current.status).toBe('checking')
    await waitFor(() => expect(result.current.status).toBe('online'))
  })

  it('is offline when the backend is unreachable, and recheck asks again', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('down')).mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', f)
    const { result } = renderHook(() => useBackendStatus())
    await waitFor(() => expect(result.current.status).toBe('offline'))
    act(() => result.current.recheck())
    expect(result.current.status).toBe('checking')
    await waitFor(() => expect(result.current.status).toBe('online'))
    expect(f).toHaveBeenCalledTimes(2)
  })
})
