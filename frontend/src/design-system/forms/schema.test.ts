import { describe, expect, it } from 'vitest'
import type { SettingSchema } from '../../api/dev-types'
import { applyDefaults, diffValues, formatStepValue, isSliceLocked, splitAdvanced, validate } from './schema'

const settings: SettingSchema[] = [
  { key: 'chunking.size', label: 'Size', type: 'number', default: 600, min: 100, max: 2000, slice: 'S1', required: true },
  { key: 'retrieval.mode', label: 'Mode', type: 'select', default: 'semantic', options: [{ value: 'semantic', label: 'Semantic' }, { value: 'hybrid', label: 'Hybrid' }], slice: 'S2' },
  { key: 'storage.bm25', label: 'BM25', type: 'toggle', default: false, slice: 'S2' },
  { key: 'generation.system_prompt', label: 'Prompt', type: 'text', default: 'Be brief', slice: 'S1' },
  { key: 'retrieval.top_k', label: 'Top k', type: 'range', default: 6, min: 1, max: 20, slice: 'S1' },
]

describe('applyDefaults', () => {
  it('fills every key from defaults', () => {
    expect(applyDefaults(settings)).toEqual({
      'chunking.size': 600,
      'retrieval.mode': 'semantic',
      'storage.bm25': false,
      'generation.system_prompt': 'Be brief',
      'retrieval.top_k': 6,
    })
  })
  it('keeps valid given values, drops unknown keys and wrong types', () => {
    const out = applyDefaults(settings, { 'chunking.size': 400, 'storage.bm25': 'yes' as unknown as boolean, unknown: 1 })
    expect(out['chunking.size']).toBe(400)
    expect(out['storage.bm25']).toBe(false)
    expect(out).not.toHaveProperty('unknown')
  })
})

describe('validate', () => {
  it('passes defaults', () => {
    expect(validate(settings, applyDefaults(settings))).toEqual({})
  })
  it('checks min and max', () => {
    expect(validate(settings, { 'chunking.size': 50 })['chunking.size']).toMatch(/Minimum/)
    expect(validate(settings, { 'chunking.size': 5000 })['chunking.size']).toMatch(/Maximum/)
    expect(validate(settings, { 'retrieval.top_k': 21 })['retrieval.top_k']).toMatch(/Maximum/)
  })
  it('checks required and number type', () => {
    expect(validate(settings, {})['chunking.size']).toBe('Required')
    expect(validate(settings, { 'chunking.size': NaN })['chunking.size']).toBe('Required')
    expect(validate(settings, { 'chunking.size': 'x' as unknown as number })['chunking.size']).toBe('Enter a number')
  })
  it('checks select options but ignores empty optional values', () => {
    expect(validate(settings, { 'chunking.size': 600, 'retrieval.mode': 'fuzzy' })['retrieval.mode']).toBeDefined()
    expect(validate(settings, { 'chunking.size': 600 })).toEqual({})
  })
})

describe('diffValues', () => {
  it('lists differing keys only, sorted', () => {
    expect(diffValues({ b: 1, a: 'x', c: true }, { b: 2, a: 'x', c: true })).toEqual([{ key: 'b', left: 1, right: 2 }])
  })
  it('treats a missing key as a difference', () => {
    expect(diffValues({ a: 1 }, { b: 2 })).toEqual([
      { key: 'a', left: 1, right: undefined },
      { key: 'b', left: undefined, right: 2 },
    ])
  })
  it('is empty for equal profiles', () => {
    expect(diffValues({ a: 1 }, { a: 1 })).toEqual([])
  })
})

describe('isSliceLocked', () => {
  it('locks later slices only', () => {
    expect(isSliceLocked('S1', 'S1')).toBe(false)
    expect(isSliceLocked('S2', 'S1')).toBe(true)
    expect(isSliceLocked('S2', 'S3')).toBe(false)
  })
})

describe('formatStepValue', () => {
  it('uses the decimals of the step', () => {
    expect(formatStepValue(0.5, 0.05)).toBe('0.50')
    expect(formatStepValue(3, 1)).toBe('3')
    expect(formatStepValue(Number.NaN, 1)).toBe('')
  })
})

describe('splitAdvanced', () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` })) as never[]
  it('shows the first 3, folds the rest', () => {
    const r = splitAdvanced(mk(5), new Set(), new Set())
    expect(r.visible).toHaveLength(3)
    expect(r.advanced).toHaveLength(2)
    expect(r.forceOpen).toBe(false)
  })
  it('forces open on error or change inside Advanced only', () => {
    expect(splitAdvanced(mk(5), new Set(['k4']), new Set()).forceOpen).toBe(true)
    expect(splitAdvanced(mk(5), new Set(), new Set(['k3'])).forceOpen).toBe(true)
    expect(splitAdvanced(mk(5), new Set(['k0']), new Set(['k1'])).forceOpen).toBe(false)
  })
})
