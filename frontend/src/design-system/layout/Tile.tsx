import './layout.css'
import type { HTMLAttributes, ReactNode } from 'react'

export interface TileProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** short tile title (one concern per tile) */
  title?: ReactNode
  /** id for the title; the tile gets aria-labelledby automatically */
  titleId?: string
  /** right side of the head: tags, buttons */
  actions?: ReactNode
  children?: ReactNode
}

/** One tile of the puzzle grid: a glass card with an optional head. Renders a <section>. */
export function Tile({ title, titleId, actions, children, className = '', ...rest }: TileProps) {
  return (
    <section className={`dc-card ds-tile ${className}`.trim()} aria-labelledby={title && titleId ? titleId : undefined} {...rest}>
      {(title || actions) && (
        <div className="dc-card__head">
          {title && <h2 className="dc-card__title" id={titleId}>{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}
