import { useEffect, useState } from 'react'
import { useBackendStatus } from '../../../../api/dev-real'
import { listRuns } from './eval-api'
import type { EvalRun } from './eval-types'

/** Finished evaluation runs for Reports → Quality: undefined while unknown or when the backend is offline or has none. */
export function useLiveRuns(enabled: boolean): EvalRun[] | undefined {
  const { status } = useBackendStatus()
  const [runs, setRuns] = useState<EvalRun[]>()
  useEffect(() => {
    if (!enabled || status !== 'online') return
    let off = false
    listRuns().then((r) => { if (!off) setRuns(r.filter((x) => x.status === 'done')) }, () => { if (!off) setRuns(undefined) })
    return () => { off = true }
  }, [enabled, status])
  return runs && runs.length > 0 ? runs : undefined
}
