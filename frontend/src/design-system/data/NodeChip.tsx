import './node-chip.css'
import type { ButtonHTMLAttributes } from 'react'
import { toneVar } from '../charts/chart-utils'
import type { Tone } from '../charts/chart-utils'

export interface NodeChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** colour of the dot: chart colour 1..6, status ok / warn / bad, or muted */
  tone?: Tone
  label: string
  /** small text after the label (e.g. a cosine value) */
  tag?: string
  /** warn border */
  warn?: boolean
}

/** Small pill: colour dot, label, optional tag. A button (does not submit); without `onClick` it is inert. */
export function NodeChip({ tone = 'muted', label, tag, warn, onClick, className = '', type = 'button', ...rest }: NodeChipProps) {
  return (
    <button type={type} className={`ds-node-chip${warn ? ' ds-node-chip--warn' : ''} ${className}`.trim()} onClick={onClick} disabled={rest.disabled ?? !onClick} {...rest}>
      <span className="ds-node-chip__dot" style={{ background: toneVar(tone) }} />
      <span className="ds-node-chip__label">{label}</span>
      {tag && <span className="ds-node-chip__tag">{tag}</span>}
    </button>
  )
}
