import './fold.css'
import type { ReactNode } from 'react'

export interface FoldProps {
  title: ReactNode
  open?: boolean
  /** bold title, for a fold inside a card; default is a muted title above a table */
  strong?: boolean
  className?: string
  children: ReactNode
}

/** Collapsed details: the content stays reachable but folded. */
export function Fold({ title, open, strong = false, className = '', children }: FoldProps) {
  return (
    <details className={`ds-fold${strong ? ' ds-fold--strong' : ''} ${className}`.trim()} open={open}>
      <summary>{title}</summary>
      {children}
    </details>
  )
}
