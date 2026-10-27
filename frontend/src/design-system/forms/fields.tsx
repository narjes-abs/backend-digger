import './forms.css'
import { useState } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { formatStepValue } from './schema'

/** Small "i" icon; the full help text sits in the tooltip. Pair it with a one-sentence hint. */
export function InfoIcon({ text }: { text: string }) {
  return <span className="sf__info" title={text} aria-hidden="true">i</span>
}

export interface NumberFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'step'> {
  value: number | undefined
  /** NaN when the field is emptied */
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  /** show the faint "min to max" text beside the field (needs min and max) */
  showRange?: boolean
}

/** Compact number input; owner prefers number fields over sliders, with the range as faint text. */
export function NumberField({ value, onChange, min, max, step = 1, showRange = false, className = '', ...rest }: NumberFieldProps) {
  const input = (
    <input {...rest} className={`sf__input sf__input--number ${className}`.trim()} type="number" min={min} max={max} step={step}
      value={typeof value === 'number' && !Number.isNaN(value) ? value : ''}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))} />
  )
  if (!showRange || min === undefined || max === undefined) return input
  return (
    <div className="sf__numrange">
      {input}
      <span className="sf__rangehint">{formatStepValue(min, step)} to {formatStepValue(max, step)}</span>
    </div>
  )
}

/** Wrapped flex row of small fields (two per row), the compact layout used on config tiles. */
export function CompactRow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`sf ${className}`.trim()}>{children}</div>
}

export interface AdvancedFoldProps {
  count: number
  /** open by itself, e.g. when a hidden setting has an error or an unsaved change */
  forceOpen?: boolean
  children: ReactNode
}

/** "Advanced (n)" fold: shows only the first few settings; the rest sit here, closed by default. */
export function AdvancedFold({ count, forceOpen = false, children }: AdvancedFoldProps) {
  const [open, setOpen] = useState(false)
  return (
    <details className="sf__adv" open={open || forceOpen} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="sf__adv-btn">Advanced ({count})</summary>
      <CompactRow className="sf__adv-body">{children}</CompactRow>
    </details>
  )
}
