import { describe, expect, it } from 'vitest'
import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import {
  MAX_ZOOM, baseXY, centerOn, clampZoom, duplicateIds, explainedNote, focusId, groupPoints, isStale, panBy, summarize, toScreen, zoomAt,
} from './vectors-logic'

const pt = (id: string, extra: Partial<VectorPoint> = {}): VectorPoint => ({
  id, x: 0, y: 0, source: 's', type: 'json', team: null, status: null, api_key: null, indexed_at: null, snippet: '', ...extra,
})
const box = { w: 400, h: 300, pad: 20 }
const DAY = 86_400_000

describe('scale and zoom', () => {
  it('maps -1..1 into the padded box with y flipped', () => {
    expect(baseXY(-1, 1, box)).toEqual([20, 20])
    expect(baseXY(1, -1, box)).toEqual([380, 280])
    expect(baseXY(0, 0, box)).toEqual([200, 150])
  })
  it('zoom keeps the point under the cursor fixed', () => {
    const v0 = { k: 1, tx: 0, ty: 0 }
    const v1 = zoomAt(v0, 120, 80, 2)
    expect(v1.k).toBe(2)
    expect(120 * v1.k + v1.tx).toBeCloseTo(120) // the base point under the cursor stays put
    expect(v1.tx).toBeCloseTo(-120)
    expect(v1.ty).toBeCloseTo(-80)
  })
  it('clamps zoom and pans', () => {
    expect(clampZoom(1000)).toBe(MAX_ZOOM)
    expect(zoomAt({ k: MAX_ZOOM, tx: 5, ty: 5 }, 10, 10, 2)).toEqual({ k: MAX_ZOOM, tx: 5, ty: 5 })
    expect(panBy({ k: 2, tx: 1, ty: 2 }, 3, -4)).toEqual({ k: 2, tx: 4, ty: -2 })
  })
  it('centerOn puts the point in the middle', () => {
    const v = centerOn(0.5, -0.25, box, 3)
    const [sx, sy] = toScreen(0.5, -0.25, box, v)
    expect(sx).toBeCloseTo(200)
    expect(sy).toBeCloseTo(150)
  })
})

describe('colour grouping', () => {
  it('counts, orders by size and gives tones 1..n', () => {
    const pts = [pt('a', { source: 'x' }), pt('b', { source: 'y' }), pt('c', { source: 'y' }), pt('d', { source: null })]
    const { groups, toneOf, labelOf } = groupPoints(pts, 'source')
    expect(groups.map((g) => [g.label, g.count, g.tone])).toEqual([['y', 2, 1], ['(none)', 1, 2], ['x', 1, 3]])
    expect(toneOf.get('c')).toBe(1)
    expect(labelOf.get('d')).toBe('(none)')
  })
  it('folds the tail into one muted "other" after six groups', () => {
    const pts = Array.from({ length: 8 }, (_, i) => pt(`p${i}`, { source: `s${i}` }))
    const { groups, toneOf, labelOf } = groupPoints(pts, 'source')
    expect(groups).toHaveLength(6)
    expect(groups[5]).toEqual({ label: 'other', count: 3, tone: 'muted' })
    expect(toneOf.get('p7')).toBe('muted')
    expect(labelOf.get('p7')).toBe('s7') // tooltips still name the real value
  })
  it('uses exactly six tones when there are six groups', () => {
    const pts = Array.from({ length: 6 }, (_, i) => pt(`p${i}`, { team: `t${i}` }))
    expect(groupPoints(pts, 'team').groups.every((g) => g.tone !== 'muted')).toBe(true)
  })
})

describe('summary', () => {
  const now = Date.parse('2026-10-25T00:00:00Z')
  it('stale means older than 7 days; unknown dates are not stale', () => {
    expect(isStale(new Date(now - 8 * DAY).toISOString(), now)).toBe(true)
    expect(isStale(new Date(now - 6 * DAY).toISOString(), now)).toBe(false)
    expect(isStale(null, now)).toBe(false)
    expect(isStale('garbage', now)).toBe(false)
  })
  it('summarises a map', () => {
    const map: VectorMap = {
      points: [pt('a', { indexed_at: new Date(now - 9 * DAY).toISOString() }), pt('b', { source: 'z' }), pt('c', { indexed_at: new Date(now).toISOString() }), pt('d', { source: null })],
      duplicates: [{ a: 'a', b: 'b', cosine: 0.99 }, { a: 'b', b: 'c', cosine: 0.98 }],
      explained: 0.2728,
    }
    expect(duplicateIds(map).size).toBe(3)
    expect(summarize(map, now)).toEqual({ chunks: 4, sources: 2, duplicatePairs: 2, duplicateChunks: 3, stalePct: 25, explainedPct: 27 })
    expect(explainedNote(27)).toContain('27%')
    expect(summarize({ points: [], duplicates: [], explained: 0 }, now).stalePct).toBe(0)
  })
  it('accepts only known focus ids', () => {
    expect(focusId('a', [pt('a')])).toBe('a')
    expect(focusId('x', [pt('a')])).toBeNull()
    expect(focusId(null, [pt('a')])).toBeNull()
  })
})
