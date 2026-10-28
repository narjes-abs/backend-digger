import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VectorMap } from '../../../../api/dev-real'
import type { IngestEvent } from '../../../../api/dev-types'
import { newRunRecord } from '../../../../api/dev-logic'
import { RunFollower, followReducer, initialFollowState } from './run-follower'

const progress = (file: string, stage: 'chunking' | 'writing_vectors', seq = 0): IngestEvent =>
  ({ v: 1, session_id: 's', seq, type: 'ingest_progress', data: { file, stage, status: 'running', done: 1, total: 2, message: '' } })
const done: IngestEvent = { v: 1, session_id: 's', seq: 9, type: 'ingest_done', data: { files: 1, chunks: 2, failed: 0 } }
const mapOf = (...ids: string[]): VectorMap => ({ points: ids.map((id) => ({ id })) as VectorMap['points'], duplicates: [], explained: 0 })

/** A run's event stream the test pushes into; it rejects with AbortError when its signal aborts, like fetch. */
function channel() {
  const queue: IngestEvent[] = []
  let ended = false
  let failure: unknown
  let wake = () => {}
  const stream = (signal: AbortSignal): AsyncIterable<IngestEvent> => ({
    async *[Symbol.asyncIterator]() {
      signal.addEventListener('abort', () => { failure = new DOMException('aborted', 'AbortError'); wake() })
      for (;;) {
        if (queue.length) { yield queue.shift()!; continue }
        if (failure) throw failure
        if (ended) return
        await new Promise<void>((r) => { wake = r })
      }
    },
  })
  return {
    stream,
    push: (...evs: IngestEvent[]) => { queue.push(...evs); wake() },
    end: () => { ended = true; wake() },
    fail: (e: unknown) => { failure = e; wake() },
  }
}

function setup(maps: VectorMap[] = []) {
  const runs = new Map<string, ReturnType<typeof channel>>()
  const run = (id: string) => { if (!runs.has(id)) runs.set(id, channel()); return runs.get(id)! }
  const fetchMap = vi.fn(() => Promise.resolve(maps.length > 1 ? maps.shift()! : maps[0] ?? mapOf()))
  const f = new RunFollower({ streamEvents: (id, signal) => run(id).stream(signal), fetchMap })
  return { f, run, fetchMap }
}

const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('followReducer', () => {
  it('counts new chunks only while a run is going, and rings them either way', () => {
    let s = followReducer(initialFollowState, { type: 'map', map: mapOf('a') })
    expect(s.freshIds.size).toBe(0) // the first load is not an addition
    s = followReducer(s, { type: 'start', run: newRunRecord('r', '2026-01-01T00:00:00Z', []) })
    s = followReducer(s, { type: 'map', map: mapOf('a', 'b', 'c') })
    expect([s.newCount, [...s.freshIds]]).toEqual([2, ['b', 'c']])
    s = followReducer(s, { type: 'end' })
    s = followReducer(s, { type: 'map', map: mapOf('a', 'b', 'c', 'd') })
    expect([s.newCount, s.freshIds.size]).toEqual([2, 3])
    expect(followReducer(s, { type: 'ringOver' }).freshIds.size).toBe(0)
  })
})

describe('RunFollower.follow', () => {
  it('folds the events of several runs into one record and ends once', async () => {
    const { f, run } = setup()
    const out = f.follow(['r1', 'r2'], newRunRecord('r1', '2026-01-01T00:00:00Z', ['a.json']))
    expect(f.getState().running).toBe(true)
    expect(f.hasFollowed).toBe(true)
    run('r1').push(progress('a.json', 'chunking'), done)
    run('r1').end()
    await flush()
    expect(f.getState().running).toBe(true) // still on r2
    run('r2').push(progress('b.json', 'chunking'))
    run('r2').end()
    expect(await out).toEqual({ current: true, error: undefined })
    const s = f.getState()
    expect(s.running).toBe(false)
    expect(s.run?.files.map((x) => x.file)).toEqual(['a.json', 'b.json'])
    expect(s.run?.summary).toEqual(done.data)
  })

  it('reports a stream error but swallows an abort', async () => {
    const { f, run } = setup()
    const out = f.follow(['r1'], newRunRecord('r1', 'x', []))
    run('r1').fail(new Error('The run was not found.'))
    expect(await out).toEqual({ current: true, error: 'The run was not found.' })
    const out2 = f.follow(['r2'], newRunRecord('r2', 'x', []))
    f.stop()
    expect(await out2).toEqual({ current: false, error: undefined })
  })

  it('stop() cancels a map load in flight and drops its late result', async () => {
    let signal!: AbortSignal
    let resolve!: (m: VectorMap) => void
    const fetchMap = vi.fn((s: AbortSignal) => { signal = s; return new Promise<VectorMap>((r) => { resolve = r }) })
    const f = new RunFollower({ streamEvents: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }), fetchMap })
    f.setMapWanted(true)
    f.stop()
    expect(signal.aborted).toBe(true)
    resolve(mapOf('a', 'b'))
    await flush()
    expect(f.getState().map).toBeNull()
    expect(vi.getTimerCount()).toBe(0) // no ring timer armed after the page is gone
  })

  it('a lost connection keeps the run locked and still follows the remaining runs', async () => {
    const { f, run } = setup()
    const out = f.follow(['r1', 'r2'], newRunRecord('r1', 'x', []))
    run('r1').fail(new Error('Connection lost'))
    run('r2').push(progress('b.json', 'chunking'), done)
    run('r2').end()
    expect(await out).toEqual({ current: true, error: 'Connection lost' })
    expect(f.getState().running).toBe(true)
    expect(f.getState().run?.files.map((x) => x.file)).toEqual(['b.json'])
  })

  it('a newer follow takes over: the old one stops quietly and its late events are dropped', async () => {
    const { f, run } = setup()
    const first = f.follow(['r1'], newRunRecord('r1', 'x', []))
    run('r1').push(progress('old.json', 'chunking'))
    await flush()
    const second = f.follow(['r2'], newRunRecord('r2', 'x', []))
    run('r1').push(progress('late.json', 'chunking'))
    expect(await first).toEqual({ current: false, error: undefined })
    expect(f.getState().running).toBe(true)
    expect(f.getState().run?.run_id).toBe('r2')
    expect(f.getState().run?.files).toEqual([])
    run('r2').end()
    expect((await second).current).toBe(true)
  })

  it('a new run resets the new-chunk count', async () => {
    const { f, run } = setup([mapOf('a'), mapOf('a', 'b')])
    f.setMapWanted(true)
    await flush()
    void f.follow(['r1'], newRunRecord('r1', 'x', []))
    run('r1').push(progress('a.json', 'writing_vectors'))
    await vi.advanceTimersByTimeAsync(2000) // throttled behind the on-screen load
    expect(f.getState().newCount).toBe(1)
    void f.follow(['r2'], newRunRecord('r2', 'x', []))
    expect(f.getState().newCount).toBe(0)
  })
})

describe('RunFollower map refresh', () => {
  it('refetches at most once per window, with one trailing refetch, and once more when the run ends', async () => {
    const { f, run, fetchMap } = setup()
    f.setMapWanted(true) // the on-screen load
    await flush()
    expect(fetchMap).toHaveBeenCalledTimes(1)
    const out = f.follow(['r1'], newRunRecord('r1', 'x', []))
    run('r1').push(progress('a.json', 'chunking')) // does not change chunks
    run('r1').push(progress('a.json', 'writing_vectors', 1), progress('a.json', 'writing_vectors', 2))
    await flush()
    expect(fetchMap).toHaveBeenCalledTimes(1) // inside the window: one trailing timer only
    await vi.advanceTimersByTimeAsync(1999)
    expect(fetchMap).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMap).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMap).toHaveBeenCalledTimes(2) // nothing more without events
    run('r1').push(progress('a.json', 'writing_vectors', 3)) // window over: loads at once
    await flush()
    expect(fetchMap).toHaveBeenCalledTimes(3)
    run('r1').push(progress('a.json', 'writing_vectors', 4)) // inside the window again: a trailing timer
    run('r1').push(done)
    run('r1').end()
    await out
    expect(fetchMap).toHaveBeenCalledTimes(4) // the final refetch, not throttled
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMap).toHaveBeenCalledTimes(4) // the trailing timer was cleared
  })

  it('does not fetch while the map is hidden', async () => {
    const { f, run, fetchMap } = setup()
    const out = f.follow(['r1'], newRunRecord('r1', 'x', []))
    run('r1').push(progress('a.json', 'writing_vectors'), done)
    run('r1').end()
    await out
    expect(fetchMap).not.toHaveBeenCalled()
    f.reloadMap()
    expect(fetchMap).not.toHaveBeenCalled()
    f.setMapWanted(true)
    expect(fetchMap).toHaveBeenCalledTimes(1)
  })

  it('drops a map response that a newer load overtook', async () => {
    const resolvers: Array<(m: VectorMap) => void> = []
    const f = new RunFollower({ streamEvents: () => ({ async *[Symbol.asyncIterator]() {} }), fetchMap: () => new Promise((r) => { resolvers.push(r) }) })
    f.setMapWanted(true)
    f.reloadMap()
    resolvers[1](mapOf('new'))
    resolvers[0](mapOf('old'))
    await flush()
    expect(f.getState().map?.points.map((p) => p.id)).toEqual(['new'])
  })

  it('keeps fresh chunks ringed until the ring time after the last addition', async () => {
    const { f } = setup([mapOf('a'), mapOf('a', 'b'), mapOf('a', 'b', 'c')])
    f.setMapWanted(true)
    await flush()
    f.reloadMap()
    await flush()
    expect([...f.getState().freshIds]).toEqual(['b'])
    await vi.advanceTimersByTimeAsync(3000)
    f.reloadMap()
    await flush()
    expect([...f.getState().freshIds]).toEqual(['b', 'c'])
    await vi.advanceTimersByTimeAsync(5999)
    expect(f.getState().freshIds.size).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.getState().freshIds.size).toBe(0)
  })

  it('reports a failed map load', async () => {
    const f = new RunFollower({ streamEvents: () => ({ async *[Symbol.asyncIterator]() {} }), fetchMap: () => Promise.reject(new Error('down')) })
    f.setMapWanted(true)
    await flush()
    expect(f.getState().mapError).toBe('down')
  })
})
