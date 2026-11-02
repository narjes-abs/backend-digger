// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/dev-real'
import type { Job } from '../../api/ingest-api'

const api = vi.hoisted(() => ({ getJob: vi.fn() }))
vi.mock('../../api/ingest-api', () => api)

import { useJob } from './use-job'

const job = (over: Partial<Job>): Job => ({ id: 'j1', kind: 'remove_folder', status: 'running', done: 0, total: 10, message: '', result: null, error: null, started_at: 0, updated_at: 0, ...over })
const flush = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => { api.getJob.mockReset(); vi.useFakeTimers() })
afterEach(() => vi.useRealTimers())

describe('useJob', () => {
  it('polls while the job runs and stops after it is done', async () => {
    api.getJob.mockResolvedValueOnce(job({ done: 2 })).mockResolvedValueOnce(job({ done: 6 })).mockResolvedValue(job({ status: 'done', done: 10 }))
    const { result } = renderHook(() => useJob('j1', { intervalMs: 1000 }))
    expect(result.current.kind).toBe('loading')
    await flush(0)
    expect(result.current).toMatchObject({ kind: 'job', job: { done: 2 } })
    await flush(1000)
    expect(result.current).toMatchObject({ kind: 'job', job: { done: 6 } })
    await flush(1000)
    expect(result.current).toMatchObject({ kind: 'job', job: { status: 'done' } })
    await flush(10_000)
    expect(api.getJob).toHaveBeenCalledTimes(3)
  })

  it('stops on a failed job', async () => {
    api.getJob.mockResolvedValue(job({ status: 'failed', error: 'disk full' }))
    const { result } = renderHook(() => useJob('j1'))
    await flush(0)
    await flush(5000)
    expect(result.current).toMatchObject({ kind: 'job', job: { error: 'disk full' } })
    expect(api.getJob).toHaveBeenCalledTimes(1)
  })

  it('reports an unknown job on 404 and stops polling', async () => {
    api.getJob.mockRejectedValue(new ApiError('Job not found', 404))
    const { result } = renderHook(() => useJob('j1'))
    await flush(0)
    expect(result.current).toEqual({ kind: 'unknown' })
    await flush(5000)
    expect(api.getJob).toHaveBeenCalledTimes(1)
  })

  it('keeps polling after a network error and keeps the last job', async () => {
    api.getJob.mockResolvedValueOnce(job({ done: 3 })).mockRejectedValueOnce(new Error('The backend is not reachable.')).mockResolvedValue(job({ done: 7 }))
    const { result } = renderHook(() => useJob('j1'))
    await flush(0)
    await flush(1000)
    expect(result.current).toMatchObject({ kind: 'job', job: { done: 3 }, error: 'The backend is not reachable.' })
    await flush(1000)
    expect(result.current).toMatchObject({ kind: 'job', job: { done: 7 } })
    expect((result.current as { error?: string }).error).toBeUndefined()
  })

  it('stops polling on unmount and does nothing without an id', async () => {
    api.getJob.mockResolvedValue(job({}))
    const { unmount } = renderHook(() => useJob('j1'))
    await flush(0)
    unmount()
    await flush(5000)
    expect(api.getJob).toHaveBeenCalledTimes(1)
    renderHook(() => useJob(null))
    await flush(5000)
    expect(api.getJob).toHaveBeenCalledTimes(1)
  })
})
