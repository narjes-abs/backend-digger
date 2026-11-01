import '../primitives.css'
import './access-pending.css'
import type { ReactNode } from 'react'

export interface AccessPendingProps {
  /** the account that is waiting, shown under the text */
  email?: string
  /** "Check again" button; omit to hide it */
  onCheck?: () => void
  checking?: boolean
  /** "Back to sign in" button (e.g. sign out and open the sign-in page); omit to hide it */
  onBack?: () => void
  /** extra line under the steps */
  children?: ReactNode
}

/** Friendly "your account is waiting for approval" card: icon, short message, what happens next, one action. Put it inside `AuthCard`. */
export function AccessPending({ email, onCheck, checking = false, onBack, children }: AccessPendingProps) {
  return (
    <section className="ds-pending" aria-labelledby="ds-pending-title">
      <span className="ds-pending__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 3h10M7 21h10M8 3v4l4 5-4 5v4M16 3v4l-4 5 4 5v4" />
        </svg>
      </span>
      <h1 className="ds-pending__title" id="ds-pending-title">Thanks, your request is in</h1>
      <p className="ds-pending__text">The owner will look at it soon. You do not need to do anything else.</p>
      <ol className="ds-pending__steps" aria-label="What happens next">
        <li data-done="true">You requested access</li>
        <li data-current="true">Waiting for the owner to approve</li>
        <li>You can start using the app</li>
      </ol>
      {email && <p className="ds-pending__who">Request sent for <strong>{email}</strong></p>}
      {children}
      {(onCheck || onBack) && (
        <div className="ds-pending__actions">
          {onCheck && <button type="button" className="dc-btn dc-btn--primary" disabled={checking} onClick={onCheck}>{checking ? 'Checking…' : 'Check again'}</button>}
          {onBack && <button type="button" className="dc-btn" onClick={onBack}>Back to sign in</button>}
        </div>
      )}
    </section>
  )
}
