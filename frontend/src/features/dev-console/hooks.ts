import { useCallback, useEffect, useState } from 'react'
import type { DevClient } from '../../api/dev-types'
import { useDevClient } from './context'

export interface AsyncState<T> {
  data: T | undefined
  error: Error | undefined
  loading: boolean
  /** run the loader again (keeps the old data until the new one arrives) */
  reload: () => void
}

/**
 * Loads data from the client: `useAsync((c) => c.getOverview())`. Re-runs when `deps` change.
 * Safe in StrictMode (late results of a cancelled run are ignored). For reads only: start writes from event handlers.
 */
export function useAsync<T>(load: (client: DevClient) => Promise<T>, deps: unknown[] = []): AsyncState<T> {
  const client = useDevClient()
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true }))
    load(client).then(
      (data) => { if (!cancelled) setState({ data, loading: false }) },
      (err: unknown) => { if (!cancelled) setState({ error: err instanceof Error ? err : new Error(String(err)), loading: false }) },
    )
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, tick, ...deps])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data: state.data, error: state.error, loading: state.loading, reload }
}
