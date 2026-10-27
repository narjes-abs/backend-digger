// Pure helpers for schema-driven settings. No DOM, no storage: safe to unit test in node.
import type { ProfileDiffEntry, SettingSchema, SettingValue, SliceId } from '../../api/dev-types'

export type SettingValues = Record<string, SettingValue>

/** Values for every schema key: the given value when present and of the right type, else the default. */
export function applyDefaults(settings: SettingSchema[], values: Partial<SettingValues> = {}): SettingValues {
  const out: SettingValues = {}
  for (const s of settings) {
    const v = values[s.key]
    out[s.key] = v !== undefined && typeMatches(s, v) ? v : s.default
  }
  return out
}

function typeMatches(s: SettingSchema, v: SettingValue): boolean {
  switch (s.type) {
    case 'number':
    case 'range':
      return typeof v === 'number' && Number.isFinite(v)
    case 'toggle':
      return typeof v === 'boolean'
    default:
      return typeof v === 'string'
  }
}

/** Error text per invalid key (empty object = valid). Checks required, number type, min and max, select options. */
export function validate(settings: SettingSchema[], values: Partial<SettingValues>): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const s of settings) {
    const v = values[s.key]
    const empty = v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))
    if (empty) {
      if (s.required) errors[s.key] = 'Required'
      continue
    }
    if (s.type === 'number' || s.type === 'range') {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        errors[s.key] = 'Enter a number'
      } else if (s.min !== undefined && v < s.min) {
        errors[s.key] = `Minimum is ${s.min}`
      } else if (s.max !== undefined && v > s.max) {
        errors[s.key] = `Maximum is ${s.max}`
      }
    } else if (s.type === 'select' && s.options && !s.options.some((o) => o.value === v)) {
      errors[s.key] = 'Pick one of the options'
    }
  }
  return errors
}

/** Setting values that differ between two profiles, by key, in key order. A missing key counts as a difference. */
export function diffValues(left: Partial<SettingValues>, right: Partial<SettingValues>): ProfileDiffEntry[] {
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
  return keys.filter((k) => left[k] !== right[k]).map((k) => ({ key: k, left: left[k], right: right[k] }))
}

const SLICE_ORDER: SliceId[] = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']

/** True when a setting's slice comes after the current slice (shown disabled with a tag). */
export function isSliceLocked(slice: SliceId, current: SliceId): boolean {
  return SLICE_ORDER.indexOf(slice) > SLICE_ORDER.indexOf(current)
}

/** A number as shown next to a slider: as many decimals as the step has (0.05 gives "0.50"). */
export function formatStepValue(v: number, step = 1): string {
  if (!Number.isFinite(v)) return ''
  const s = String(step)
  const decimals = s.includes('.') ? s.split('.')[1].length : 0
  return v.toFixed(decimals)
}

/** How many settings of a step tile stay visible before the rest folds into "Advanced". */
export const VISIBLE_COUNT = 3

/**
 * Splits settings into the always-visible ones and the collapsed "Advanced" ones.
 * Advanced must open by itself when one of its settings has an error or an unsaved change (forceOpen).
 */
export function splitAdvanced(
  settings: SettingSchema[],
  errorKeys: ReadonlySet<string>,
  changedKeys: ReadonlySet<string>,
  cut = VISIBLE_COUNT,
): { visible: SettingSchema[]; advanced: SettingSchema[]; forceOpen: boolean } {
  const visible = settings.slice(0, cut)
  const advanced = settings.slice(cut)
  const forceOpen = advanced.some((s) => errorKeys.has(s.key) || changedKeys.has(s.key))
  return { visible, advanced, forceOpen }
}
