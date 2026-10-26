import type { ReactNode } from 'react'
import type { AsyncState } from '../hooks'

/** Shows "Loading", an error with Retry, or `children(data)`. */
export function AsyncView<T>({ state, children }: { state: AsyncState<T>; children: (data: T) => ReactNode }) {
  if (state.data !== undefined) return <>{children(state.data)}</>
  if (state.error) {
    return (
      <div className="dc-card dc-error" role="alert">
        Could not load: {state.error.message}{' '}
        <button type="button" className="dc-btn dc-btn--sm" onClick={state.reload}>Retry</button>
      </div>
    )
  }
  return <div className="dc-card dc-empty" role="status">Loading...</div>
}
