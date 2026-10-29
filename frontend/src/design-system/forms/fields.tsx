import './forms.css'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { formatStepValue } from './schema'

/** Small "i" button; click (or Enter/Space) opens the full help text, click again, click elsewhere or Escape closes it. Pair it with a one-sentence hint. */
export function InfoIcon({ text }: { text: string }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!pos) return
    const close = (e: Event) => { if (!(e.target instanceof Node && (ref.current?.contains(e.target) || popRef.current?.contains(e.target)))) setPos(null) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPos(null) }
    const off = () => setPos(null)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    window.addEventListener('scroll', off, true)
    window.addEventListener('resize', off)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('scroll', off, true)
      window.removeEventListener('resize', off)
    }
  }, [pos])
  function toggle() {
    if (pos) return setPos(null)
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), top: r.bottom + 6 })
  }
  return (
    <span className="sf__info-wrap">
      <button ref={ref} type="button" className="sf__info" aria-label="More information" aria-expanded={pos !== null} onClick={toggle}>i</button>
      {pos && createPortal(<span ref={popRef} className="sf__info-pop" role="tooltip" style={pos}>{text}</span>, document.body)}
    </span>
  )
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
