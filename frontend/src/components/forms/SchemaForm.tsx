import { useId } from 'react'
import type { SettingSchema, SettingValue, SliceId } from '../../api/dev-types'
import { formatStepValue, isSliceLocked } from './schema'
import './forms.css'

export interface SchemaFormProps {
  settings: SettingSchema[]
  values: Record<string, SettingValue>
  /** called with the new value; number inputs send NaN when emptied (validate() reports it as Required) */
  onChange: (key: string, value: SettingValue) => void
  /** settings of a later slice are shown disabled with a slice tag */
  currentSlice: SliceId
  /** from validate(); shown under the field */
  errors?: Record<string, string>
  /** disable everything (e.g. while saving) */
  disabled?: boolean
  /** values are shown but cannot be edited (clearly locked look, values stay fully readable) */
  readOnly?: boolean
  /** setting keys that the caller renders itself */
  skip?: string[]
}

export function SchemaForm({ settings, values, onChange, currentSlice, errors = {}, disabled = false, readOnly = false, skip = [] }: SchemaFormProps) {
  const uid = useId()
  return (
    <div className={`sf${readOnly ? ' sf--readonly' : ''}`}>
      {settings.filter((s) => !skip.includes(s.key)).map((s) => {
        const locked = isSliceLocked(s.slice, currentSlice)
        const off = disabled || locked || readOnly
        const id = `${uid}-${s.key}`
        const hintId = `${id}-hint`
        const v = values[s.key] ?? s.default
        const error = errors[s.key]
        const describedBy = s.help || error ? hintId : undefined
        const common = { id, disabled: off, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined } as const
        const hint = (s.help || error) && <p id={hintId} className={`sf__hint${error ? ' is-error' : ''}`}>{error ?? s.help}</p>
        return (
          <div key={s.key} className={`sf__row${s.type === 'toggle' ? ' sf__row--toggle' : ''}${locked ? ' is-locked' : ''}${error ? ' has-error' : ''}`}>
            <div className="sf__head">
              <label className="sf__label" htmlFor={id}>
                {s.label}
                {s.unit && <span className="sf__unit"> ({s.unit})</span>}
                {s.required && <span className="sf__req" aria-hidden="true"> *</span>}
              </label>
              {(s.reindex || locked) && (
                <span className="sf__tags">
                  {s.reindex && <span className="sf__pill" title="Changing this needs a re-index of the data">re-index</span>}
                  {locked && <span className="sf__pill" title={`Available from slice ${s.slice}`}>{s.slice}</span>}
                </span>
              )}
              {s.type === 'toggle' && (
                <input {...common} className="sf__switch" type="checkbox" role="switch" checked={Boolean(v)} onChange={(e) => onChange(s.key, e.target.checked)} />
              )}
            </div>
            {s.type !== 'toggle' && (
              <div className="sf__control">
                {s.type === 'number' && (
                  <input {...common} className="sf__input sf__input--number" type="number" min={s.min} max={s.max} step={s.step ?? 1}
                    value={typeof v === 'number' && !Number.isNaN(v) ? v : ''}
                    onChange={(e) => onChange(s.key, e.target.value === '' ? NaN : Number(e.target.value))} />
                )}
                {s.type === 'range' && (
                  <div className="sf__range">
                    <input {...common} type="range" min={s.min ?? 0} max={s.max ?? 1} step={s.step ?? 1} value={Number(v)}
                      onChange={(e) => onChange(s.key, Number(e.target.value))} />
                    <output htmlFor={id} className="sf__value">{formatStepValue(Number(v), s.step ?? 1)}</output>
                    <div className="sf__ticks" aria-hidden="true"><span>{formatStepValue(s.min ?? 0, s.step ?? 1)}</span><span>{formatStepValue(s.max ?? 1, s.step ?? 1)}</span></div>
                  </div>
                )}
                {s.type === 'select' && (
                  <select {...common} className="sf__input" title={String(v)} value={String(v)} onChange={(e) => onChange(s.key, e.target.value)}>
                    {s.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                )}
                {s.type === 'text' && (s.multiline ? (
                  <textarea {...common} className="sf__input sf__textarea" rows={4} value={String(v)} onChange={(e) => onChange(s.key, e.target.value)} />
                ) : (
                  <input {...common} className="sf__input" type="text" title={String(v)} value={String(v)} onChange={(e) => onChange(s.key, e.target.value)} />
                ))}
              </div>
            )}
            {hint}
          </div>
        )
      })}
    </div>
  )
}
