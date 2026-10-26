import './scroll-list.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export interface ScrollListProps {
  label: string
  /** how many more rows a click on the footer button adds (omit when everything is shown) */
  moreCount?: number
  onMore?: () => void
  busy?: boolean
  /** box height in px; the box scrolls inside it so the page never jumps */
  height?: number
  /** treat height as a maximum, so a short list stays short */
  fit?: boolean
  /** change this to scroll the box back to the top (new filter, new search) */
  resetKey?: unknown
  children: ReactNode
}

/** The "Latest entries" look: a fixed-height box with its own scroll, sticky table header and a sticky "Show N more" footer. */
export function ScrollList({ label, moreCount = 0, onMore, busy, height = 420, fit, resetKey, children }: ScrollListProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.scrollTo({ top: 0 }) }, [resetKey])
  return (
    <div className="dc-scrollbox" ref={ref} style={fit ? { maxHeight: height } : { height }} aria-busy={!!busy} tabIndex={0} role="region" aria-label={label}>
      {children}
      {moreCount > 0 && onMore && (
        <div className="dc-scrollbox__more"><button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={onMore}>Show {moreCount} more</button></div>
      )}
    </div>
  )
}

/** Client-side paging for a list already in memory. `resetKey` puts it back to the first page. */
export function useShown(total: number, page: number, resetKey?: unknown) {
  const [shown, setShown] = useState(page)
  useEffect(() => { setShown(page) }, [resetKey, page])
  return {
    shown: Math.min(shown, total),
    moreCount: Math.min(page, Math.max(0, total - shown)),
    more: () => setShown((n) => n + page),
  }
}
