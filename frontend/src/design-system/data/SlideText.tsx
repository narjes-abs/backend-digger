import './slide-text.css'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

const SLIDE_SPEED = 40 // px per second

export interface SlideTextProps {
  children: ReactNode
  className?: string
}

/**
 * One line of text, ellipsis at rest. When it is wider than its box it slides sideways to show the whole text while the closest
 * `.ds-slide-host` ancestor is hovered or focused. Put `ds-slide-host` on the row that holds it.
 */
export function SlideText({ children, className = '' }: SlideTextProps) {
  const boxRef = useRef<HTMLSpanElement>(null)
  const ref = useRef<HTMLSpanElement>(null)
  const [over, setOver] = useState(0)
  useLayoutEffect(() => {
    const box = boxRef.current
    const el = ref.current
    if (!box || !el) return
    // measured against the outer box: the inner text changes width while it slides, which would switch the slide off and on again
    const measure = () => { const o = Math.max(0, Math.ceil(el.scrollWidth - box.clientWidth)); setOver((p) => (p === o ? p : o)) }
    measure()
    // also when the pointer arrives: the row may have been resized by a layout that settled after the first measure
    const host = box.closest('.ds-slide-host')
    host?.addEventListener('pointerenter', measure)
    host?.addEventListener('focusin', measure)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(box)
    return () => { ro?.disconnect(); host?.removeEventListener('pointerenter', measure); host?.removeEventListener('focusin', measure) }
  }, [children])
  const style = { '--ds-slide-shift': `${-over}px`, '--ds-slide-dur': `${Math.max(2, over / SLIDE_SPEED / 0.6)}s` } as React.CSSProperties
  return (
    <span ref={boxRef} className={`ds-slide ${className}`.trim()} data-overflow={over > 0} style={style}>
      <span ref={ref} className="ds-slide__text">{children}</span>
    </span>
  )
}
