import './hero.css'
import type { ReactNode } from 'react'

export interface HeroProps {
  /** small tag above the headline */
  tag?: ReactNode
  /** the h1 */
  title: ReactNode
  /** one short paragraph */
  children?: ReactNode
  /** buttons or links under the paragraph */
  actions?: ReactNode
  /** mockup or picture beside (wide) or under (narrow) the text */
  visual?: ReactNode
}

/** Page opener: small tag, h1, paragraph, actions, optional visual. Side by side from 760 px of its own width, stacked below. */
export function Hero({ tag, title, children, actions, visual }: HeroProps) {
  return (
    <header className="ds-hero-host">
      <div className={`ds-hero${visual ? ' ds-hero--visual' : ''}`}>
        <div className="ds-hero__copy">
          {tag && <span className="ds-hero__tag dc-tag">{tag}</span>}
          <h1 className="ds-hero__title">{title}</h1>
          {children && <p className="ds-hero__text">{children}</p>}
          {actions && <div className="ds-hero__actions">{actions}</div>}
        </div>
        {visual && <div className="ds-hero__visual">{visual}</div>}
      </div>
    </header>
  )
}
