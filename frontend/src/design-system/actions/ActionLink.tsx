import './action-link.css'
import type { ButtonHTMLAttributes, HTMLAttributes } from 'react'

export interface ActionLinkProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** accent (default) for normal actions, bad for destructive ones, ok / warn for status actions */
  tone?: 'accent' | 'bad' | 'ok' | 'warn'
}

/** Class for an action that must be a real link (`<a>`, router `Link`): same look as `ActionLink`. */
export const actionLinkClass = (tone: ActionLinkProps['tone'] = 'accent') => `ds-action ds-action--${tone}`

/** Coloured text action for a list row: no border or background (same look as DeleteLink). Always give it an aria-label that names the row. */
export function ActionLink({ tone = 'accent', className = '', type = 'button', ...rest }: ActionLinkProps) {
  return <button type={type} className={`${actionLinkClass(tone)} ${className}`.trim()} {...rest} />
}

/** Wrapped row of `ActionLink`s (and `DeleteLink`) for the last cell of a list row. */
export function RowActions({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ds-row-actions ${className}`.trim()} {...rest} />
}
