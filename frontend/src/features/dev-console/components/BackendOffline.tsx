import { backendStartHint } from '../../../api/backend-status'

/** Shown by modules that need the real backend when GET /health fails. The start command only shows on localhost. */
export function BackendOffline({ onRetry }: { onRetry?: () => void }) {
  const hint = backendStartHint()
  return (
    <div className="dc-card dc-error" role="alert">
      {hint ? <>Backend offline: start it with <code>{hint}</code></> : 'Backend not reachable. Try again in a moment.'}{' '}
      {onRetry && <button type="button" className="dc-btn dc-btn--sm" onClick={onRetry}>Check again</button>}
    </div>
  )
}
