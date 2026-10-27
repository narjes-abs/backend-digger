import './metric-tile.css'
import type { HTMLAttributes, ReactNode } from 'react'

export interface MetricTileProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label: ReactNode
  value: ReactNode
  hint?: ReactNode
  /** colours the value with a status text token */
  tone?: 'ok' | 'warn' | 'bad'
  /** class for the value line, e.g. a smaller font for long values */
  valueClassName?: string
  /** extra rows under the value (change arrow, links) */
  children?: ReactNode
  /** rows under the hint (links) */
  footer?: ReactNode
}

/** One summary number: label, big value, optional hint. Put several in a `MetricRow`. */
export function MetricTile({ label, value, hint, tone, valueClassName = '', children, footer, className = '', ...rest }: MetricTileProps) {
  const valueCls = `dc-kpi__value${tone ? ` ds-metric--${tone}` : ''} ${valueClassName}`.trim()
  return (
    <div className={`dc-kpi ${className}`.trim()} {...rest}>
      <div className="dc-kpi__label">{label}</div>
      <div className={valueCls}>{value}</div>
      {children}
      {hint && <div className="dc-kpi__hint">{hint}</div>}
      {footer}
    </div>
  )
}

/** Auto-fitting row of `MetricTile`s. */
export function MetricRow({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`dc-kpis ${className}`.trim()} {...rest} />
}
