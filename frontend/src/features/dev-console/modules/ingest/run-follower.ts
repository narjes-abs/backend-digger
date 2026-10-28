/** Follows ingest runs and keeps the chunk map fresh while they go: a pure reducer for the state, a class for the timing, a hook for React. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getVectorMap } from '../../../../api/dev-real'
import type { VectorMap } from '../../../../api/dev-real'
import type { IngestEvent, IngestRunRecord } from '../../../../api/dev-types'
import { applyIngestEvent } from '../../../../api/dev-logic'
import { streamRunEvents } from '../../../../api/ingest-api'
import { MAP_REFETCH_MS, NEW_RING_MS, changesChunks, newIds, refetchDue } from './map/map-live'

export interface FollowState {
  run: IngestRunRecord | null
  running: boolean
  map: VectorMap | null
  mapError?: string
  /** chunks added by the latest map loads; ringed until NEW_RING_MS after the last addition */
  freshIds: ReadonlySet<string>
  /** chunks added while the current run is going */
  newCount: number
}

export type FollowAction =
  | { type: 'start'; run: IngestRunRecord }
  | { type: 'event'; event: IngestEvent; at: string }
  | { type: 'end' }
  | { type: 'map'; map: VectorMap }
  | { type: 'mapFailed'; message: string }
  | { type: 'ringOver' }

export const initialFollowState: FollowState = { run: null, running: false, map: null, freshIds: new Set(), newCount: 0 }

/** Folds run events and map loads into one state. Chunks not in the previous map are fresh, and counted only while a run is going. */
export function followReducer(s: FollowState, a: FollowAction): FollowState {
  switch (a.type) {
    case 'start': return { ...s, run: a.run, running: true, newCount: 0 }
    case 'event': return s.run ? { ...s, run: applyIngestEvent(s.run, a.event, a.at) } : s
    case 'end': return { ...s, running: false }
    case 'map': {
      const added = newIds(s.map?.points, a.map.points)
      if (!added.length) return { ...s, map: a.map, mapError: undefined }
      return { ...s, map: a.map, mapError: undefined, freshIds: new Set([...s.freshIds, ...added]), newCount: s.running ? s.newCount + added.length : s.newCount }
    }
    case 'mapFailed': return { ...s, mapError: a.message }
    case 'ringOver': return { ...s, freshIds: new Set() }
  }
}

type Timer = ReturnType<typeof setTimeout>
export interface Clock { now(): number; setTimeout(fn: () => void, ms: number): Timer; clearTimeout(t: Timer | undefined): void }
const realClock: Clock = { now: () => Date.now(), setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (t) => globalThis.clearTimeout(t) }

export interface FollowerDeps {
  streamEvents: (runId: string, signal: AbortSignal) => AsyncIterable<IngestEvent>
  fetchMap: (signal: AbortSignal) => Promise<VectorMap>
  clock?: Clock
}

/** How one follow ended: `current` is false when a newer follow (or stop) took over; `error` is set unless it ended normally or was aborted. */
export interface FollowResult { current: boolean; error?: string }

export class RunFollower {
  private state = initialFollowState
  private listeners = new Set<() => void>()
  private readonly deps: FollowerDeps
  private readonly clock: Clock
  private abort?: AbortController
  private followed = false
  private mapWanted = false
  private mapSeq = 0
  private mapAbort?: AbortController
  private lastMapAt: number | null = null
  private mapTimer?: Timer
  private ringTimer?: Timer

  constructor(deps: FollowerDeps) {
    this.deps = deps
    this.clock = deps.clock ?? realClock
  }

  getState = (): FollowState => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  /** True once any run was followed (the reload replay then stays out of the way). */
  get hasFollowed() { return this.followed }

  private dispatch(a: FollowAction) {
    const next = followReducer(this.state, a)
    if (next === this.state) return
    const fresh = next.freshIds !== this.state.freshIds && next.freshIds.size > 0
    this.state = next
    if (fresh) {
      this.clock.clearTimeout(this.ringTimer)
      this.ringTimer = this.clock.setTimeout(() => this.dispatch({ type: 'ringOver' }), NEW_RING_MS)
    }
    this.listeners.forEach((fn) => fn())
  }

  /** The map is fetched only while it is shown; turning it on loads it. */
  setMapWanted(wanted: boolean) {
    this.mapWanted = wanted
    if (wanted) void this.loadMap()
  }
  /** Load the map again now (retry, or after a removal), if it is shown. */
  reloadMap() {
    if (this.mapWanted) void this.loadMap()
  }

  private loadMap() {
    const seq = ++this.mapSeq
    this.mapAbort?.abort() // a newer load supersedes the one in flight
    const ac = new AbortController()
    this.mapAbort = ac
    this.lastMapAt = this.clock.now()
    return this.deps.fetchMap(ac.signal).then(
      (map) => { if (seq === this.mapSeq) this.dispatch({ type: 'map', map }) },
      (e: unknown) => { if (seq === this.mapSeq) this.dispatch({ type: 'mapFailed', message: e instanceof Error ? e.message : 'Could not load the map.' }) },
    )
  }

  private clearMapTimer() {
    this.clock.clearTimeout(this.mapTimer)
    this.mapTimer = undefined
  }

  /** While a run is going: refetch on events that change the chunk count, at most once per MAP_REFETCH_MS (a skipped one is retried when the gap is over). */
  private mapOnEvent() {
    if (!this.mapWanted) return
    const now = this.clock.now()
    if (refetchDue(this.lastMapAt, now)) { this.clearMapTimer(); void this.loadMap(); return }
    if (this.mapTimer !== undefined) return
    this.mapTimer = this.clock.setTimeout(() => { this.mapTimer = undefined; if (this.mapWanted) void this.loadMap() }, MAP_REFETCH_MS - (now - (this.lastMapAt ?? 0)))
  }

  /** Follow runs one after another, folding their events into one run record (a reindex of several sources makes several runs). */
  async follow(runIds: string[], initial: IngestRunRecord): Promise<FollowResult> {
    this.abort?.abort()
    const ac = new AbortController()
    this.abort = ac
    this.followed = true
    this.dispatch({ type: 'start', run: initial })
    let error: string | undefined
    for (const id of runIds) {
      try {
        for await (const event of this.deps.streamEvents(id, ac.signal)) {
          if (ac.signal.aborted) break // events already parsed when a newer follow took over
          this.dispatch({ type: 'event', event, at: new Date(this.clock.now()).toISOString() })
          if (changesChunks(event)) this.mapOnEvent()
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') break
        error ??= e instanceof Error ? e.message : 'The run stopped unexpectedly.'
      }
      if (ac.signal.aborted) break
    }
    const current = this.abort === ac
    if (current) {
      // a failed follow keeps the run locked: the backend may still be writing
      if (!error) this.dispatch({ type: 'end' })
      this.clearMapTimer()
      if (this.mapWanted) void this.loadMap() // one final refetch when the run ends
    }
    return { current, error }
  }

  /** Abort the run and drop the timers (the page is gone). A stopped run does not report as current. */
  stop() {
    this.abort?.abort()
    this.abort = undefined
    this.mapSeq++ // a map load still in flight is cancelled and its late result dropped
    this.mapAbort?.abort()
    this.mapAbort = undefined
    this.clearMapTimer()
    this.clock.clearTimeout(this.ringTimer)
  }
}

/** One follower for the page; `mapWanted` says whether the map is on screen. */
export function useRunFollower(mapWanted: boolean): [FollowState, RunFollower] {
  const [follower] = useState(() => new RunFollower({ streamEvents: streamRunEvents, fetchMap: getVectorMap }))
  const state = useSyncExternalStore(follower.subscribe, follower.getState)
  useEffect(() => { follower.setMapWanted(mapWanted) }, [follower, mapWanted])
  useEffect(() => () => follower.stop(), [follower])
  return [state, follower]
}
