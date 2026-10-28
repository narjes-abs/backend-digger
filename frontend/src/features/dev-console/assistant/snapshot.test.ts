import { describe, expect, it } from 'vitest'
import { buildSnapshot, byteSize, contextLabel, MAX_CONTEXT_BYTES, snapshotKey, trimContext } from './snapshot'

describe('trimContext', () => {
  it('keeps small contexts untouched', () => {
    const c = { a: 1, rows: ['x', 'y'] }
    expect(trimContext(c)).toEqual(c)
  })
  it('trims big arrays and long strings under the limit', () => {
    const c = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'word '.repeat(60) })), note: 'n'.repeat(9000) }
    const out = trimContext(c)
    expect(byteSize(out)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
    expect(Array.isArray(out.rows)).toBe(true)
  })
  it('marks how many array items were cut', () => {
    const out = trimContext({ rows: Array.from({ length: 300 }, (_, i) => `row number ${i} `.repeat(3)) }, 600)
    const rows = out.rows as string[]
    expect(rows[rows.length - 1]).toMatch(/^…\d+ more$/)
  })
  it('drops trailing keys as the last resort', () => {
    const c: Record<string, unknown> = {}
    for (let i = 0; i < 200; i++) c[`key${i}`] = 'v'.repeat(50)
    expect(byteSize(trimContext(c, 500))).toBeLessThanOrEqual(500)
  })
  it('does not mutate the input and survives cycles', () => {
    const c = { rows: [1, 2, 3] }
    trimContext(c, 5)
    expect(c.rows).toHaveLength(3)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(trimContext(loop)).toEqual({})
  })
})

describe('snapshot', () => {
  it('keeps the whole page object within 4 KB', () => {
    const s = buildSnapshot({ route: '/dev/logs?area=api', module: 'logs', tab: 'api', title: 'Logs', context: { rows: Array.from({ length: 500 }, (_, i) => ({ i, m: 'message text '.repeat(10) })) } })
    expect(byteSize(s)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
  })
  it('key changes with tab and context, not with route noise', () => {
    const base = { route: '/dev/x', module: 'logs', tab: 'a', title: 'T', context: { n: 1 } }
    expect(snapshotKey(base)).toBe(snapshotKey({ ...base, route: '/dev/x?z=1' }))
    expect(snapshotKey(base)).not.toBe(snapshotKey({ ...base, tab: 'b' }))
    expect(snapshotKey(base)).not.toBe(snapshotKey({ ...base, context: { n: 2 } }))
  })
  it('labels the chip', () => {
    expect(contextLabel('Evaluation', 'Compare')).toBe('Context: Evaluation › Compare')
    expect(contextLabel('Overview')).toBe('Context: Overview')
  })
})

describe('snapshot targets', () => {
  it('keeps extra fields whole and still fits in 4 KB', () => {
    const targets = Array.from({ length: 40 }, (_, i) => `some-target-id-${i}`)
    const s = buildSnapshot({ route: '/dev/x', module: 'logs', tab: '', title: 'T', context: { rows: Array.from({ length: 300 }, (_, i) => `row ${i} `.repeat(20)) } }, MAX_CONTEXT_BYTES, { targets })
    expect(s.context.targets).toEqual(targets)
    expect(byteSize(s)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
  })
})
