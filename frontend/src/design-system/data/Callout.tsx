import './callout.css'
import type { HTMLAttributes, ReactNode } from 'react'

export interface CalloutProps extends HTMLAttributes<HTMLDivElement> {
  /** warn is the default attention colour */
  tone?: 'warn' | 'ok' | 'bad' | 'info'
  /** small padding and text, for the bottom of a summary tile */
  compact?: boolean
  icon?: ReactNode
  /** buttons or links on the right */
  actions?: ReactNode
  children: ReactNode
}

/** Attention note: coloured left bar, no bullet. Use role="alert" for blocking problems, "status" for information. */
export function Callout({ tone = 'warn', compact = false, icon, actions, children, className = '', ...rest }: CalloutProps) {
  return (
    <div className={`ds-callout${tone !== 'warn' ? ` ds-callout--${tone}` : ''}${compact ? ' ds-callout--compact' : ''} ${className}`.trim()} {...rest}>
      {icon && <span className="ds-callout__icon" aria-hidden="true">{icon}</span>}
      <div className="ds-callout__text">{children}</div>
      {actions}
    </div>
  )
}
