import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import { ConfirmDialog } from './ConfirmDialog'

export interface TypeToConfirmDialogProps {
  open: boolean
  title: string
  children?: ReactNode
  /** the text the user must type exactly before confirming */
  expected: string
  /** false hides the input and the gate, for the phases of a flow that follow the typed confirmation (default true) */
  requireTyping?: boolean
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  /** greys out the confirm button on top of the typing gate */
  confirmDisabled?: boolean
  hideConfirm?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** `ConfirmDialog` that stays locked until the user types `expected`; for removals that cannot be undone. */
export function TypeToConfirmDialog({ expected, requireTyping = true, confirmDisabled = false, open, onConfirm, children, ...rest }: TypeToConfirmDialogProps) {
  const [typed, setTyped] = useState('')
  const inputId = useId()
  useEffect(() => { if (!open) setTyped('') }, [open])
  const matches = !requireTyping || typed === expected
  return (
    <ConfirmDialog {...rest} open={open} confirmDisabled={confirmDisabled || !matches} onConfirm={() => { if (matches) onConfirm() }}>
      {children}
      {requireTyping && (
        <div className="dc-field">
          <label htmlFor={inputId}>Type <strong>{expected}</strong> to confirm</label>
          <input id={inputId} className="dc-input" value={typed} autoComplete="off" spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (matches && !confirmDisabled) onConfirm() } }} />
        </div>
      )}
    </ConfirmDialog>
  )
}
