import { useCallback, useRef, useState } from 'react'
import { compareMany, listRuns } from './eval-api'
import { finishedRuns, lastN, runsForTestset, testsetOptions } from './multi-compare'
import type { CompareManyResult } from './eval-types'

export interface LatestComparison { status: 'idle' | 'loading' | 'ready' | 'error'; res?: CompareManyResult; message?: string; runs?: number }
export interface LatestComparisonHandle { state: LatestComparison; load: () => void }

export const NEEDS_RUNS = 'Needs at least two finished evaluation runs. Start them in Evaluation > Runs.'

/** The last finished runs of the newest test set, compared once on demand (shared by every caller of `load`). */
export function useLatestComparison(): LatestComparisonHandle {
  const [state, setState] = useState<LatestComparison>({ status: 'idle' })
  const started = useRef(false)
  const load = useCallback(() => {
    if (started.current) return
    started.current = true
    setState({ status: 'loading' })
    const fail = (e: unknown) => setState({ status: 'error', message: e instanceof Error ? e.message : String(e) })
    listRuns().then((all) => {
      const done = finishedRuns(all)
      const ids = lastN(runsForTestset(done, testsetOptions(done)[0] ?? ''), 5)
      if (ids.length < 2) { setState({ status: 'error', message: NEEDS_RUNS }); return }
      return compareMany(ids).then((res) => setState({ status: 'ready', res, runs: ids.length }))
    }).catch(fail)
  }, [])
  return { state, load }
}
