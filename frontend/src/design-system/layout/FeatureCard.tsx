import './feature-card.css'
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'

export interface FeatureCardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  /** colour of the top bar and icon: chart colour 1..6; none uses the accent */
  tone?: 1 | 2 | 3 | 4 | 5 | 6
  /** small icon or glyph before the title */
  icon?: ReactNode
  children?: ReactNode
}

/** One short feature: coloured top bar, optional icon, title, text. Place several in a `TileGrid` or `FeatureGrid` of your own. */
export function FeatureCard({ title, tone, icon, children, className = '', style, ...rest }: FeatureCardProps) {
  const toned = { '--fc-tone': tone ? `var(--chart-${tone})` : 'var(--accent)', ...style } as CSSProperties
  return (
    <article className={`dc-card ds-feature ${className}`.trim()} style={toned} {...rest}>
      <div className="ds-feature__head">
        {icon && <span className="ds-feature__icon" aria-hidden="true">{icon}</span>}
        <h3 className="ds-feature__title">{title}</h3>
      </div>
      {children && <div className="ds-feature__text">{children}</div>}
    </article>
  )
}
