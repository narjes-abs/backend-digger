import { useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog'
import './delete-confirm.css'

export interface DeleteLinkProps {
  /** what is deleted, used in labels: "Delete run <name>" */
  name: string
  /** noun in the labels and the dialog title, default "item" */
  noun?: string
  /** what the dialog says is removed */
  message?: string
  busy?: boolean
  disabled?: boolean
  onConfirm: () => void
  className?: string
}

/** Red text "Delete" that asks "are you sure" in the shared ConfirmDialog. Owns its dialog state, so lists need no armed id. */
export function DeleteLink({ name, noun = 'item', message, busy = false, disabled = false, onConfirm, className = '' }: DeleteLinkProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={`ds-delete-link ${className}`.trim()} disabled={busy || disabled} aria-label={`Delete ${noun} ${name}`} onClick={() => setOpen(true)}>Delete</button>
      <ConfirmDialog open={open} title={`Delete this ${noun}?`} danger confirmLabel="Delete" onCancel={() => setOpen(false)} onConfirm={() => { setOpen(false); onConfirm() }}>
        {message ?? `The ${noun} and its stored results are removed.`}
      </ConfirmDialog>
    </>
  )
}
