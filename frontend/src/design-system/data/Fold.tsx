import './fold.css'
import type { DetailsHTMLAttributes, ReactNode } from 'react'

export interface FoldProps extends Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'title'> {
  title: ReactNode
  open?: boolean
  /** own raised box with a bordered edge, for a fold that stands on its own in a page (a debug trace) */
  boxed?: boolean
  /** bold title, for a fold inside a card; default is a muted title above a table */
  strong?: boolean
  children: ReactNode
}

/** Collapsed details: the content stays reachable but folded. */
export function Fold({ title, open, strong = false, boxed = false, className = '', children, ...rest }: FoldProps) {
  return (
    <details className={`ds-fold${strong ? ' ds-fold--strong' : ''}${boxed ? ' ds-fold--boxed' : ''} ${className}`.trim()} open={open} {...rest}>
      <summary>{title}</summary>
      {children}
    </details>
  )
}
