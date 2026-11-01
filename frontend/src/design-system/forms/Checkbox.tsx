import './checkbox.css'
import { useEffect, useRef } from 'react'
import type { InputHTMLAttributes } from 'react'

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'type'> {
  /** accessible name; shown next to the box unless `hideLabel` */
  label: string
  hideLabel?: boolean
  checked: boolean
  /** "some selected" look for a select-all box (the value is still `checked`) */
  indeterminate?: boolean
  onChange: (checked: boolean) => void
}

/** A plain labelled checkbox (row selection, select all). Passes other input attributes (`disabled`, `data-*`) to the input. */
export function Checkbox({ label, hideLabel = false, checked, indeterminate = false, onChange, className = '', ...rest }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = indeterminate && !checked }, [indeterminate, checked])
  return (
    <label className={`ds-checkbox ${className}`.trim()}>
      <input {...rest} ref={ref} className="ds-checkbox__input" type="checkbox" checked={checked} aria-label={hideLabel ? label : undefined} onChange={(e) => onChange(e.target.checked)} />
      {!hideLabel && <span className="ds-checkbox__label">{label}</span>}
    </label>
  )
}
