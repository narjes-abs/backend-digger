import './switch.css'
import type { InputHTMLAttributes } from 'react'

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'type' | 'role'> {
  /** text next to the switch (also its accessible name) */
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}

/** Small on/off switch with a text label (a real checkbox with role="switch"). Passes other input attributes (`disabled`, `data-*`) to the input. */
export function Switch({ label, checked, onChange, className = '', ...rest }: SwitchProps) {
  return (
    <label className={`ds-switch ${className}`.trim()}>
      <input {...rest} className="ds-switch__input" type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="ds-switch__label">{label}</span>
    </label>
  )
}
