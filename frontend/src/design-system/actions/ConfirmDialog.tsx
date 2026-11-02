import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** red confirm button, for removing things */
  danger?: boolean
  /** greys out the confirm button (e.g. while a preview loads) */
  confirmDisabled?: boolean
  /** shows only the cancel button, for a step that has nothing to confirm (progress, result) */
  hideConfirm?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** Modal confirm built on <dialog>; Escape and the backdrop cancel. */
export function ConfirmDialog({ open, title, children, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, confirmDisabled = false, hideConfirm = false, onConfirm, onCancel }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} className="dc-dialog" aria-labelledby="dc-dialog-title" onCancel={(e) => { e.preventDefault(); onCancel() }} onClick={(e) => { if (e.target === ref.current) onCancel() }}>
      <div className="dc-dialog__body">
        <h2 id="dc-dialog-title" className="dc-dialog__title">{title}</h2>
        <div className="dc-dialog__text">{children}</div>
        <div className="dc-dialog__actions">
          <button type="button" className="dc-btn" onClick={onCancel}>{cancelLabel}</button>
          {!hideConfirm && <button type="button" className={`dc-btn ${danger ? 'dc-btn--danger' : 'dc-btn--primary'}`} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>}
        </div>
      </div>
    </dialog>
  )
}
