import type { HTMLAttributes } from 'react'

export interface SegmentedOption<T extends string> { value: T; label: string; disabled?: boolean }

export interface SegmentedProps<T extends string> extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  /** accessible name of the group */
  label: string
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
}

/** A pill-shaped choice of one option out of a few (time range, mode). Exactly one is pressed. Passes `data-*` to the group. */
export function Segmented<T extends string>({ label, options, value, onChange, className = '', ...rest }: SegmentedProps<T>) {
  return (
    <div className={`dc-seg ${className}`.trim()} role="group" aria-label={label} {...rest}>
      {options.map((o) => (
        <button key={o.value} type="button" className="dc-seg__btn" aria-pressed={o.value === value} disabled={o.disabled} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  )
}
