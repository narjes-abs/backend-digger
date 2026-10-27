import './delete-confirm.css'

export interface DeleteConfirmProps {
  /** what is deleted, used in labels: "Delete run <name>" */
  name: string
  /** noun in the labels, default "item" */
  noun?: string
  armed: boolean
  busy?: boolean
  /** shown under the buttons when the delete failed */
  error?: string | null
  onArm: () => void
  onConfirm: () => void
  onCancel: () => void
  className?: string
}

/** Delete control. Controlled: the page owns `armed`, so only one control is armed at a time. */
export function DeleteConfirm({ name, noun = 'item', armed, busy = false, error, onArm, onConfirm, onCancel, className = '' }: DeleteConfirmProps) {
  if (!armed) {
    return (
      <span className={`ds-delete ${className}`.trim()}>
        <button type="button" className="dc-btn dc-btn--sm" aria-label={`Delete ${noun} ${name}`} title={`Delete this ${noun}`} onClick={onArm}>🗑</button>
        {error && <p className="ds-delete__err" role="alert">{error}</p>}
      </span>
    )
  }
  return (
    <span className={`ds-delete ${className}`.trim()}>
      <button type="button" className="dc-btn dc-btn--sm" disabled={busy} aria-label={`Confirm delete ${noun} ${name}`} onClick={onConfirm}>{busy ? 'Deleting...' : 'Delete?'}</button>
      <button type="button" className="dc-btn dc-btn--sm" disabled={busy} aria-label="Cancel delete" onClick={onCancel}>✕</button>
      {error && <p className="ds-delete__err" role="alert">{error}</p>}
    </span>
  )
}
