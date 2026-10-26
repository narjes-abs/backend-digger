import { forwardRef } from 'react'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
export const SHORTCUT_LABEL = isMac ? '⌘/' : 'Ctrl+/'

/** Cmd/Ctrl + / toggles the assistant (nothing else in the console uses it). */
export function isShortcut(e: KeyboardEvent): boolean {
  return e.key === '/' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey
}

interface Props { open: boolean; active: boolean; unread: number; onToggle: () => void }

export const AssistantFab = forwardRef<HTMLButtonElement, Props>(function AssistantFab({ open, active, unread, onToggle }, ref) {
  const tip = `Ask the assistant (${SHORTCUT_LABEL})`
  const state = unread > 0 ? `. ${unread} unread ${unread === 1 ? 'answer' : 'answers'}.` : active ? '. A conversation is open.' : ''
  return (
    <button ref={ref} type="button" className="da-fab" title={tip} aria-label={`${tip}${state}`}
      aria-haspopup="dialog" aria-expanded={open} aria-keyshortcuts={isMac ? 'Meta+/' : 'Control+/'} onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <circle cx="8.5" cy="11" r="1.1" fill="currentColor" /><circle cx="12" cy="11" r="1.1" fill="currentColor" /><circle cx="15.5" cy="11" r="1.1" fill="currentColor" />
      </svg>
      <span className="da-fab__label">Ask</span>
      {active && <span className="da-fab__live" title="Conversation open" aria-hidden="true" />}
      {unread > 0 && <span className="da-fab__badge" aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
    </button>
  )
})
