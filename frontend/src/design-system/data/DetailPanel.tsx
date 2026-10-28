import './detail-panel.css'
import type { HTMLAttributes, ReactNode } from 'react'

export interface DetailPanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  /** small muted kind line under the title (e.g. "source", "chunk") */
  kind?: ReactNode
  /** shows a close button when set */
  onClose?: () => void
  /** accessible name of the close button */
  closeLabel?: string
  /** chips or links under the body */
  footer?: ReactNode
  children?: ReactNode
}

/** Card for ONE selected item: title, small kind line, optional close button, body (bars, text) and an optional footer slot for chips. Passes `data-*` to the card. */
export function DetailPanel({ title, kind, onClose, closeLabel = 'Close', footer, children, className = '', ...rest }: DetailPanelProps) {
  return (
    <section className={`dc-card ds-detail ${className}`.trim()} {...rest}>
      <header className="ds-detail__head">
        <div className="ds-detail__heading">
          <h3 className="ds-detail__title">{title}</h3>
          {kind && <span className="ds-detail__kind">{kind}</span>}
        </div>
        {onClose && <button type="button" className="ds-detail__close" aria-label={closeLabel} onClick={onClose}>×</button>}
      </header>
      {children !== undefined && <div className="ds-detail__body">{children}</div>}
      {footer && <footer className="ds-detail__foot">{footer}</footer>}
    </section>
  )
}
