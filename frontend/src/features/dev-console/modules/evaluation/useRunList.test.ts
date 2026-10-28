import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pollRun, selectedRun } from './useRunList'
import type { EvalRun } from './eval-types'

const r = (id: string, status: EvalRun['status'], started = '2026-01-01') => ({ run_id: id, label: '', started_at: started, status, config: { answerer: 'simple_rag', modes: [], k: 1, groups: [] } }) as EvalRun

describe('run alias', () => {
  const runs = [r('old', 'done', '2026-01-01'), r('new', 'done', '2026-02-01'), r('live', 'running', '2026-03-01')]
  it('latest is the newest finished run', () => {
    expect(selectedRun('latest', runs)).toBe('new')
    expect(selectedRun('latest', undefined)).toBeNull()
    expect(selectedRun('latest', [r('x', 'running')])).toBeNull()
    expect(selectedRun('old', runs)).toBe('old')
    expect(selectedRun(null, runs)).toBeNull()
  })
})

describe('pollRun', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('looks after 600 ms, then every 1.5 s, and stops when the run ended', async () => {
    const seq = [r('a', 'running'), r('a', 'running'), r('a', 'done')]
    const fetchRun = vi.fn(() => Promise.resolve(seq.shift() as EvalRun))
    const onRun = vi.fn()
    const onEnded = vi.fn()
    pollRun('a', { fetchRun, onRun, onEnded })
    await vi.advanceTimersByTimeAsync(599)
    expect(fetchRun).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchRun).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1500)
    expect(fetchRun).toHaveBeenCalledTimes(2)
    expect(onEnded).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)
    expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ status: 'done' }))
    expect(onRun).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchRun).toHaveBeenCalledTimes(3)
  })

  it('tries again after a failed fetch', async () => {
    const fetchRun = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(r('a', 'failed'))
    const onEnded = vi.fn()
    pollRun('a', { fetchRun, onRun: vi.fn(), onEnded })
    await vi.advanceTimersByTimeAsync(600)
    expect(onEnded).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('the stop function cancels pending and in-flight ticks', async () => {
    const fetchRun = vi.fn(() => Promise.resolve(r('a', 'running')))
    const onRun = vi.fn()
    const stop = pollRun('a', { fetchRun, onRun, onEnded: vi.fn() })
    await vi.advanceTimersByTimeAsync(600)
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchRun).toHaveBeenCalledTimes(1)
    const stop2 = pollRun('b', { fetchRun, onRun, onEnded: vi.fn() })
    stop2()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchRun).toHaveBeenCalledTimes(1)
  })
})
