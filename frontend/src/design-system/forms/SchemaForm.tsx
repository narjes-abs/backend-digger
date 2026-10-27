import { useId } from 'react'
import type { SettingSchema, SettingValue, SliceId } from '../../api/dev-types'
import { isSliceLocked, splitAdvanced } from './schema'
import { AdvancedFold, CompactRow, InfoIcon, NumberField } from './fields'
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
  /** setting keys with an unsaved change; a closed Advanced section opens by itself when it holds one */
  changedKeys?: ReadonlySet<string>
}

const NO_KEYS: ReadonlySet<string> = new Set()
const firstSentence = (x: string) => x.split(/(?<=[.!?])\s/)[0]

export function SchemaForm({ settings, values, onChange, currentSlice, errors = {}, disabled = false, readOnly = false, skip = [], changedKeys = NO_KEYS }: SchemaFormProps) {
  const uid = useId()
  const shown = settings.filter((s) => !skip.includes(s.key) && !isSliceLocked(s.slice, currentSlice))
  const { visible, advanced, forceOpen } = splitAdvanced(shown, new Set(Object.keys(errors).filter((k) => errors[k])), changedKeys)
  const renderRow = (s: SettingSchema) => {
        const locked = isSliceLocked(s.slice, currentSlice)
        const off = disabled || locked || readOnly
        const id = `${uid}-${s.key}`
        const hintId = `${id}-hint`
        const v = values[s.key] ?? s.default
        const error = errors[s.key]
        const describedBy = s.help || error ? hintId : undefined
        const common = { id, disabled: off, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined } as const
        const longHelp = !error && s.help ? s.help.trim() !== firstSentence(s.help).trim() : false
        const hint = (s.help || error) && <p id={hintId} className={`sf__hint${error ? ' is-error' : ''}`}>{error ?? (s.help ? firstSentence(s.help) : s.help)}</p>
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
              {longHelp && s.help && <InfoIcon text={s.help} />}
              {s.type === 'toggle' && (
                <input {...common} className="sf__switch" type="checkbox" role="switch" checked={Boolean(v)} onChange={(e) => onChange(s.key, e.target.checked)} />
              )}
            </div>
            {s.type !== 'toggle' && (
              <div className="sf__control">
                {s.type === 'number' && (
                  <NumberField {...common} value={typeof v === 'number' ? v : undefined} min={s.min} max={s.max} step={s.step ?? 1} onChange={(n) => onChange(s.key, n)} />
                )}
                {s.type === 'range' && (
                  <NumberField {...common} value={Number.isNaN(Number(v)) ? undefined : Number(v)} min={s.min ?? 0} max={s.max ?? 1} step={s.step ?? 1} showRange onChange={(n) => onChange(s.key, n)} />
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
  }
  return (
    <CompactRow className={readOnly ? 'sf--readonly' : ''}>
      {visible.map(renderRow)}
      {advanced.length > 0 && <AdvancedFold count={advanced.length} forceOpen={forceOpen}>{advanced.map(renderRow)}</AdvancedFold>}
    </CompactRow>
  )
}
