// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DedupeJob } from '../../../../api/ingest-api'

const api = vi.hoisted(() => ({ startDedupeJob: vi.fn(), getDedupeJob: vi.fn(), getActiveDedupeJob: vi.fn() }))
vi.mock('../../../../api/ingest-api', async (orig) => ({ ...(await orig<typeof import('../../../../api/ingest-api')>()), ...api }))

import { DedupeJobError } from '../../../../api/ingest-api'
import { ModuleActiveProvider } from '../../keep-alive'
import { DEDUPE_POLL_MS, useDedupeJob } from './useDedupeJob'

const job = (over: Partial<DedupeJob> = {}): DedupeJob => ({ id: 'j1', state: 'running', total: 10, done: 2, failed: 0, left: 8, failures: [], removed_doc_ids: [], removed_chunk_ids: [], created_at: 'now', finished_at: null, ...over })
const tick = (ms = DEDUPE_POLL_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  Object.values(api).forEach((f) => f.mockReset())
  api.getActiveDedupeJob.mockResolvedValue(null)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('useDedupeJob', () => {
  it('has no job when the backend has none and nothing is remembered', async () => {
    const { result } = renderHook(() => useDedupeJob())
    await flush()
    expect(result.current.job).toBeUndefined()
    expect(result.current.active).toBe(false)
    expect(api.getDedupeJob).not.toHaveBeenCalled()
  })

  it('picks up the running job after a reload, asks every 5 s, reports progress and the end once, then stops asking', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    api.getDedupeJob
      .mockResolvedValueOnce(job({ done: 5, left: 5, removed_doc_ids: ['d1'], removed_chunk_ids: ['c1'] }))
      .mockResolvedValueOnce(job({ done: 5, left: 5, removed_doc_ids: ['d1'], removed_chunk_ids: ['c1'] })) // nothing moved
      .mockResolvedValueOnce(job({ state: 'done', done: 10, left: 0, finished_at: 'later', removed_doc_ids: ['d1', 'd2'] }))
    const onProgress = vi.fn(), onFinished = vi.fn()
    const { result } = renderHook(() => useDedupeJob({ onProgress, onFinished }))
    await flush()
    expect(result.current.active).toBe(true)
    expect(localStorage.getItem('dedupe-job-id')).toBe('j1')
    expect(api.getDedupeJob).not.toHaveBeenCalled()
    await tick()
    expect(api.getDedupeJob).toHaveBeenCalledTimes(1)
    expect(api.getDedupeJob).toHaveBeenCalledWith('j1')
    expect(result.current.job?.done).toBe(5)
    expect([...result.current.removedDocIds]).toEqual(['d1'])
    expect([...result.current.removedChunkIds]).toEqual(['c1'])
    expect(onProgress).toHaveBeenCalledTimes(1)
    await tick()
    expect(onProgress).toHaveBeenCalledTimes(1) // same counts: no reload
    await tick()
    expect(result.current.active).toBe(false)
    expect(result.current.job?.state).toBe('done')
    expect(onFinished).toHaveBeenCalledTimes(1)
    expect(onProgress).toHaveBeenCalledTimes(1)
    await tick(DEDUPE_POLL_MS * 3)
    expect(api.getDedupeJob).toHaveBeenCalledTimes(3)
    expect(onFinished).toHaveBeenCalledTimes(1)
  })

  it('never has two requests in flight, even when an answer takes longer than the interval', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    let release: (j: DedupeJob) => void = () => undefined
    api.getDedupeJob.mockImplementation(() => new Promise<DedupeJob>((r) => { release = r }))
    renderHook(() => useDedupeJob())
    await flush()
    await tick(DEDUPE_POLL_MS * 4)
    expect(api.getDedupeJob).toHaveBeenCalledTimes(1)
    release(job({ done: 3, left: 7 }))
    await tick()
    expect(api.getDedupeJob).toHaveBeenCalledTimes(2)
  })

  it('keeps asking after a failed request', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    api.getDedupeJob.mockRejectedValueOnce(new Error('The backend is not reachable.')).mockResolvedValue(job({ done: 4, left: 6 }))
    const { result } = renderHook(() => useDedupeJob())
    await flush()
    await tick()
    expect(result.current.error).toBe('The backend is not reachable.')
    await tick()
    expect(result.current.error).toBeUndefined()
    expect(result.current.job?.done).toBe(4)
  })

  it('shows the remembered job once when it is already over, and does not ask again', async () => {
    localStorage.setItem('dedupe-job-id', 'j1')
    api.getDedupeJob.mockResolvedValue(job({ state: 'done_with_failures', done: 8, failed: 2, left: 0 }))
    const onFinished = vi.fn()
    const { result } = renderHook(() => useDedupeJob({ onFinished }))
    await flush()
    expect(result.current.job?.state).toBe('done_with_failures')
    expect(result.current.active).toBe(false)
    await tick(DEDUPE_POLL_MS * 2)
    expect(api.getDedupeJob).toHaveBeenCalledTimes(1)
    expect(onFinished).not.toHaveBeenCalled()
  })

  it('forgets a remembered id the backend does not know', async () => {
    localStorage.setItem('dedupe-job-id', 'gone')
    api.getDedupeJob.mockRejectedValue(new DedupeJobError('Job not found', 404))
    const { result } = renderHook(() => useDedupeJob())
    await flush()
    expect(result.current.job).toBeUndefined()
    expect(localStorage.getItem('dedupe-job-id')).toBeNull()
  })

  it('reloads and says so when a running job is lost on the backend', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    api.getDedupeJob.mockRejectedValue(new DedupeJobError('Job not found', 404))
    const onFinished = vi.fn()
    const { result } = renderHook(() => useDedupeJob({ onFinished }))
    await flush()
    await tick()
    expect(result.current.job).toBeUndefined()
    expect(result.current.error).toMatch(/no longer known/)
    expect(localStorage.getItem('dedupe-job-id')).toBeNull()
    expect(onFinished).toHaveBeenCalledTimes(1)
  })

  it('start queues the job and remembers it', async () => {
    api.startDedupeJob.mockResolvedValue(job({ state: 'queued', done: 0, left: 10 }))
    const { result } = renderHook(() => useDedupeJob())
    const items = [{ kind: 'remove_document' as const, doc_id: 'a', label: 'Remove a.md' }]
    await act(async () => { await result.current.start(items) })
    expect(api.startDedupeJob).toHaveBeenCalledWith(items)
    expect(result.current.job?.state).toBe('queued')
    expect(result.current.active).toBe(true)
    expect(localStorage.getItem('dedupe-job-id')).toBe('j1')
  })

  it('start on a 409 attaches to the running job and still throws the reason', async () => {
    api.startDedupeJob.mockRejectedValue(new DedupeJobError('A duplicates job is already running (id j9).', 409, 'j9'))
    api.getDedupeJob.mockResolvedValue(job({ id: 'j9' }))
    const { result } = renderHook(() => useDedupeJob())
    let failure: unknown
    await act(async () => { await result.current.start([]).catch((e: unknown) => { failure = e }) })
    expect((failure as Error).message).toBe('A duplicates job is already running (id j9).')
    expect(result.current.job?.id).toBe('j9')
    expect(result.current.active).toBe(true)
  })

  it('start on a 409 whose job id header was not readable attaches to the active job', async () => {
    api.startDedupeJob.mockRejectedValue(new DedupeJobError('A duplicates job is already running (id j9).', 409, null))
    api.getActiveDedupeJob.mockResolvedValue(job({ id: 'j9' }))
    const { result } = renderHook(() => useDedupeJob())
    await flush()
    await act(async () => { await result.current.start([]).catch(() => undefined) })
    expect(result.current.job?.id).toBe('j9')
    expect(result.current.active).toBe(true)
  })

  it('a job restored already finished hides no rows, one that finished while this page followed it does', async () => {
    localStorage.setItem('dedupe-job-id', 'j1')
    api.getDedupeJob.mockResolvedValue(job({ state: 'done', done: 10, left: 0, removed_doc_ids: ['d1'], removed_chunk_ids: ['c1'] }))
    const first = renderHook(() => useDedupeJob())
    await flush()
    expect(first.result.current.job?.state).toBe('done')
    expect(first.result.current.removedDocIds.size).toBe(0)
    expect(first.result.current.removedChunkIds.size).toBe(0)
    first.unmount()
    api.getActiveDedupeJob.mockResolvedValue(job())
    const second = renderHook(() => useDedupeJob())
    await flush()
    await tick()
    expect(second.result.current.job?.state).toBe('done')
    expect([...second.result.current.removedDocIds]).toEqual(['d1'])
  })

  it('dismiss closes a finished job and forgets it, but not a running one', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    api.getDedupeJob.mockResolvedValue(job({ state: 'done', done: 10, left: 0 }))
    const { result } = renderHook(() => useDedupeJob())
    await flush()
    act(() => result.current.dismiss())
    expect(result.current.job).toBeDefined()
    await tick()
    act(() => result.current.dismiss())
    expect(result.current.job).toBeUndefined()
    expect(localStorage.getItem('dedupe-job-id')).toBeNull()
  })

  it('does not ask while the console module is hidden, asks at once when it is shown again, and stops after unmount', async () => {
    api.getActiveDedupeJob.mockResolvedValue(job())
    api.getDedupeJob.mockResolvedValue(job({ done: 6, left: 4 }))
    let shown = true
    const wrapper = ({ children }: { children: ReactNode }) => <ModuleActiveProvider value={shown}>{children}</ModuleActiveProvider>
    const { rerender, unmount } = renderHook(() => useDedupeJob(), { wrapper })
    await flush()
    shown = false
    rerender()
    await tick(DEDUPE_POLL_MS * 3)
    expect(api.getDedupeJob).not.toHaveBeenCalled()
    shown = true
    rerender()
    await flush()
    expect(api.getDedupeJob).toHaveBeenCalledTimes(1) // the last answer is old: no waiting
    unmount()
    await tick(DEDUPE_POLL_MS * 3)
    expect(api.getDedupeJob).toHaveBeenCalledTimes(1)
  })
})
