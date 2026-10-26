import type { ReactNode } from 'react'

/** Standard module page: title, optional subtitle and actions, then the content. `stickyHead` keeps the header in view while scrolling. */
export function ModulePage({ title, subtitle, actions, stickyHead, children }: { title: string; subtitle?: string; actions?: ReactNode; stickyHead?: boolean; children?: ReactNode }) {
  return (
    <div className="dc-page">
      <div className={`dc-page__head${stickyHead ? ' dc-page__head--sticky' : ''}`}>
        <div>
          <h1 className="dc-page__title">{title}</h1>
          {subtitle && <p className="dc-page__sub">{subtitle}</p>}
        </div>
        {actions && <div className="dc-page__actions">{actions}</div>}
      </div>
      {children}
    </div>
  )
}
