import { BACKEND_START_HINT } from '../../../api/dev-real'

/** Shown by modules that need the real backend when GET /health fails. */
export function BackendOffline({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="dc-card dc-error" role="alert">
      Backend offline: start it with <code>{BACKEND_START_HINT}</code>{' '}
      {onRetry && <button type="button" className="dc-btn dc-btn--sm" onClick={onRetry}>Check again</button>}
    </div>
  )
}
