import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

export interface MenuItem { key: string; node: (props: { className: string; role: 'menuitem'; tabIndex: number; onClick: () => void }) => ReactNode }

/** A "⋯" actions menu: button + menu, closes on Escape / outside click, arrow keys move between items. */
export function ActionsMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    const onDoc = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (items.length === 0) return null

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const els = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    const i = els.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % els.length : (i - 1 + els.length) % els.length
    els[next]?.focus()
    e.preventDefault()
  }

  return (
    <div className="feed-menu" ref={root} onKeyDown={onKey}>
      <button type="button" ref={btn} className="dc-btn dc-btn--sm" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)}>⋯</button>
      {open && (
        <div className="feed-menu__list" role="menu" aria-label={label}>
          {items.map((it) => <span key={it.key}>{it.node({ className: 'feed-menu__item', role: 'menuitem', tabIndex: -1, onClick: () => setOpen(false) })}</span>)}
        </div>
      )}
    </div>
  )
}

/** A menu item that is a real link (opens in a new tab). Enter activates it natively; Escape / arrows are handled by the menu. */
export function MenuLink({ href, className, tabIndex, onClick, children }: { href: string; className: string; tabIndex: number; onClick: () => void; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={className} role="menuitem" tabIndex={tabIndex} onClick={onClick}>{children}</a>
}
