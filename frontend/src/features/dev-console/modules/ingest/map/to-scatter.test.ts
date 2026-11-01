import { describe, expect, it } from 'vitest'
import type { VectorPoint } from '../../../../../api/dev-real'
import { MAX_POINTS, duplicateChunkIds, flagDots, flagsByChunk, folderOf, samplePoints, statusesOf, toScatter, typeOf } from './to-scatter'

const pt = (id: string, source: string | null, type: string | null = null, chunk_index: number | null = null): VectorPoint => ({ id, x: 0.1, y: -0.2, source, type, chunk_index, team: null, status: null, api_key: null, indexed_at: null, snippet: `text ${id}` })
const none = new Set<string>()

describe('folderOf and typeOf', () => {
  it('uses the first path segment, else top-level files', () => {
    expect(folderOf('paypal/v1/a.json')).toBe('paypal')
    expect(folderOf('readme.md')).toBe('top-level files')
    expect(folderOf(null)).toBe('top-level files')
  })
  it('reads the type from the extension, then from metadata', () => {
    expect(typeOf({ source: 'a/B.JSON', type: null })).toBe('json')
    expect(typeOf({ source: 'notes', type: 'md' })).toBe('md')
    expect(typeOf({ source: null, type: null })).toBe('other')
  })
})

describe('statusesOf', () => {
  const points = [pt('1', 'a/x.json'), pt('2', 'a/x.json'), pt('3', 'b/y.json'), pt('4', 'c/z.md'), pt('5', 'd/w.md')]
  const duplicates = [{ a: '1', b: '2', cosine: 0.99 }, { a: '2', b: '3', cosine: 0.98 }]
  it('counts a duplicate only across different documents', () => {
    const m = statusesOf({ map: { points, duplicates }, failedSources: none })
    expect(m.get('1')).toBeUndefined()
    expect(m.get('2')).toBe('duplicate')
    expect(m.get('3')).toBe('duplicate')
  })
  it('ranks failed above flagged above duplicate', () => {
    const m = statusesOf({ map: { points, duplicates }, flags: [{ file: 'b/y.json', chunk_index: null, rule: 'r' }, { file: 'c/z.md', chunk_index: null, rule: 'r' }], failedSources: new Set(['c/z.md']) })
    expect(m.get('3')).toBe('flagged')
    expect(m.get('4')).toBe('failed')
    expect(m.get('5')).toBeUndefined()
  })
})

describe('per-chunk flags', () => {
  const points = [pt('1', 'a.json', null, 0), pt('2', 'a.json', null, 1), pt('3', 'a.json', null, 2), pt('4', 'b.json', null, 1)]
  const flags = [{ file: 'a.json', chunk_index: 1, rule: 'long_base64', excerpt: 'AAAA' }, { file: 'a.json', chunk_index: 1, rule: 'hidden_unicode' }, { file: 'a.json', chunk_index: 7, rule: 'long_base64' }, { file: 'gone.json', chunk_index: 0, rule: 'long_base64' }]
  it('flags only the chunk (file + chunk_index) that a flag names, with all its rules', () => {
    const by = flagsByChunk(points, flags)
    expect([...by.keys()]).toEqual(['2'])
    expect(by.get('2')?.map((f) => f.rule)).toEqual(['long_base64', 'hidden_unicode'])
    const m = statusesOf({ map: { points, duplicates: [] }, flags, failedSources: none })
    expect([...m.entries()]).toEqual([['2', 'flagged']])
  })
  it('a flag without chunk_index flags the whole file; other files are untouched', () => {
    const m = statusesOf({ map: { points, duplicates: [] }, flags: [{ file: 'a.json', chunk_index: null, rule: 'x' }], failedSources: none })
    expect([...m.keys()].sort()).toEqual(['1', '2', '3'])
  })
  it('keeps the order failed > flagged > duplicate', () => {
    const dup = [{ a: '1', b: '4', cosine: 0.99 }, { a: '2', b: '4', cosine: 0.99 }]
    const m = statusesOf({ map: { points, duplicates: dup }, flags, failedSources: new Set(['b.json']) })
    expect(m.get('4')).toBe('failed'); expect(m.get('2')).toBe('flagged'); expect(m.get('1')).toBe('duplicate'); expect(m.get('3')).toBeUndefined()
  })
  it('counts every current flag in the flagged chip, whether or not the chunk has a dot', () => {
    const m = toScatter({ map: { points, duplicates: [] }, flags, failedSources: new Set() })
    expect(m.statuses.find((st) => st.id === 'flagged')?.count).toBe(flags.length)
    expect(m.statuses.find((st) => st.id === 'failed')?.count).toBeUndefined()
  })
})

describe('samplePoints', () => {
  const many = Array.from({ length: 300 }, (_, i) => pt(`p${i}`, `f${i % 3}/doc${i % 30}.json`))
  it('returns everything under the cap', () => { expect(samplePoints(many, none, 400)).toBe(many) })
  it('keeps every kept chunk and gives each document a fair share', () => {
    const keep = new Set(['p0', 'p1', 'p2'])
    const out = samplePoints(many, keep, 60)
    expect(out.length).toBe(60)
    for (const id of keep) expect(out.some((p) => p.id === id)).toBe(true)
    const per = new Map<string, number>()
    for (const p of out) per.set(p.source!, (per.get(p.source!) ?? 0) + 1)
    expect(Math.max(...per.values()) - Math.min(...per.values())).toBeLessThanOrEqual(3)
  })
  it('never drops kept chunks even above the cap', () => {
    const keep = new Set(many.map((p) => p.id))
    expect(samplePoints(many, keep, 10).length).toBe(300)
  })
})

describe('toScatter', () => {
  it('builds groups biggest first, types and statuses, and the totals', () => {
    const points = [pt('1', 'a/x.json'), pt('2', 'a/y.json'), pt('3', 'b.md'), pt('4', 'c/z.tex')]
    const m = toScatter({ map: { points, duplicates: [{ a: '1', b: '3', cosine: 1 }] }, flags: [{ file: 'c/z.tex', chunk_index: null, rule: 'r' }], failedSources: none })
    expect(m.groups.map((g) => g.id)).toEqual(['a', 'c', 'top-level files'])
    expect(m.types.map((t) => t.id)).toEqual(['json', 'md', 'tex'])
    expect(m.points.find((p) => p.id === '1')?.status).toBe('duplicate')
    expect(m.points.find((p) => p.id === '4')?.status).toBe('flagged')
    expect(m.points.find((p) => p.id === '2')?.status).toBeUndefined()
    expect(m.points.every((p) => m.groups.some((g) => g.id === p.group))).toBe(true)
    expect(m.total).toBe(4); expect(m.shown).toBe(4)
  })
  it('samples above the cap and reports both numbers', () => {
    const points = Array.from({ length: MAX_POINTS + 500 }, (_, i) => pt(`p${i}`, `f/d${i % 50}.json`))
    const m = toScatter({ map: { points, duplicates: [] }, failedSources: none })
    expect(m.total).toBe(MAX_POINTS + 500); expect(m.shown).toBe(MAX_POINTS)
  })
})

describe('duplicateChunkIds', () => {
  it('counts a chunk once however many pairs it is in, and ignores pairs inside one document', () => {
    const p = (id: string, source: string) => ({ id, source }) as never
    const ids = duplicateChunkIds({
      points: [p('a1', 'A'), p('a2', 'A'), p('b1', 'B'), p('c1', 'C')],
      duplicates: [{ a: 'a1', b: 'b1', cosine: 1 }, { a: 'a1', b: 'c1', cosine: 0.98 }, { a: 'a1', b: 'a2', cosine: 1 }],
    } as never)
    expect([...ids].sort()).toEqual(['a1', 'b1', 'c1'])
  })
})

describe('flagDots (stand-in dots of held-out chunks)', () => {
  const p = (id: string, source: string, chunk_index: number, x: number, y: number) => ({ id, source, chunk_index, x, y, type: null, team: null, status: null, api_key: null, snippet: '' }) as never
  const pts = [p('1', 'a.json', 0, 0, 0), p('2', 'a.json', 5, 10, 10), p('3', 'b.json', 0, 100, 0)]
  it('puts a flagged chunk beside the same-file chunk with the nearest number, amber, never on top of it', () => {
    const [d] = flagDots(pts, [{ file: 'a.json', chunk_index: 4, rule: 'r', excerpt: 'x' }])
    expect(d.status).toBe('flagged'); expect(d.group).toBe('a.json'.includes('/') ? 'x' : 'top-level files')
    expect(Math.hypot(d.x - 10, d.y - 10)).toBeGreaterThan(0); expect(Math.hypot(d.x - 10, d.y - 10)).toBeLessThan(5)
  })
  it('skips a file with no indexed chunk and a flag whose chunk already has a dot', () => {
    expect(flagDots(pts, [{ file: 'gone.json', chunk_index: 1, rule: 'r' }, { file: 'a.json', chunk_index: 5, rule: 'r' }, { file: 'b.json', chunk_index: null, rule: 'r' }])).toEqual([])
  })
  it('toScatter adds them to the points but not to the shown count', () => {
    const m = toScatter({ map: { points: pts, duplicates: [] }, flags: [{ file: 'a.json', chunk_index: 4, rule: 'r' }], failedSources: new Set() })
    expect(m.points.length).toBe(4); expect(m.shown).toBe(3)
  })
})
