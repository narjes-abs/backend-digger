// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModuleActiveProvider } from './keep-alive'
import { useLiveAnalytics } from './analytics-source'

vi.mock('./useBackendStatus', () => ({ useBackendStatus: () => ({ status: 'online', recheck: () => {} }) }))

afterEach(cleanup)

let shown = true
const Wrapper = ({ children }: { children: ReactNode }) => <ModuleActiveProvider value={shown}>{children}</ModuleActiveProvider>

describe('useLiveAnalytics in a kept-alive tab', () => {
  it('loads again when the tab comes back on screen, and not while it stays hidden', async () => {
    shown = true
    const load = vi.fn().mockResolvedValue({ n: 1 })
    const { result, rerender } = renderHook(() => useLiveAnalytics(load, []), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.settled).toBe(true))
    expect(load).toHaveBeenCalledTimes(1)

    shown = false
    rerender()
    rerender()
    expect(load).toHaveBeenCalledTimes(1)
    expect(result.current.data).toEqual({ n: 1 }) // the old numbers stay while hidden

    shown = true
    rerender()
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(result.current.data).toEqual({ n: 1 }) // and stay until the fresh ones arrive
  })
})
