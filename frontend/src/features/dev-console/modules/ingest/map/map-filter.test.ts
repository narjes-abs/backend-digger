import { describe, expect, it } from 'vitest'
import type { VectorMap } from '../../../../../api/dev-real'
import { filterMap, filterStatus, inRange } from './map-filter'

const now = Date.parse('2026-10-28T12:00:00Z')
const pt = (id: string, indexed_at: string | null) => ({ id, x: 0, y: 0, source: 's', type: null, team: null, indexed_at, snippet: '' }) as VectorMap['points'][number]
const map: VectorMap = {
  points: [pt('new', '2026-10-28T06:00:00Z'), pt('week', '2026-10-24T12:00:00Z'), pt('old', '2026-08-01T00:00:00Z'), pt('none', null)],
  duplicates: [{ a: 'new', b: 'old', cosine: 0.99 }, { a: 'new', b: 'week', cosine: 0.98 }],
  neighbours: [{ a: 'new', b: 'week', cosine: 0.8 }, { a: 'old', b: 'none', cosine: 0.7 }],
  explained: 0.5,
}

describe('inRange', () => {
  it('All takes everything, including no date', () => { expect(inRange(null, 'all', now)).toBe(true) })
  it('a missing date is outside every range', () => { expect(inRange(null, '30d', now)).toBe(false) })
  it('uses the injected now', () => {
    expect(inRange('2026-10-28T06:00:00Z', '24h', now)).toBe(true)
    expect(inRange('2026-10-24T12:00:00Z', '24h', now)).toBe(false)
    expect(inRange('2026-10-24T12:00:00Z', '7d', now)).toBe(true)
    expect(inRange('2026-10-10T00:00:00Z', '7d', now)).toBe(false)
    expect(inRange('2026-10-10T00:00:00Z', '30d', now)).toBe(true)
  })
})
describe('filterMap', () => {
  it('returns the same map for All', () => { expect(filterMap(map, 'all', now)).toBe(map) })
  it('drops chunks and the links that touched them', () => {
    const f = filterMap(map, '7d', now)
    expect(f.points.map((p) => p.id)).toEqual(['new', 'week'])
    expect(f.duplicates).toEqual([map.duplicates[1]])
    expect(f.neighbours).toEqual([map.neighbours![0]])
  })
  it('keeps a missing neighbours list missing', () => { expect(filterMap({ ...map, neighbours: undefined }, '24h', now).neighbours).toBeUndefined() })
})
describe('filterStatus', () => {
  it('reads like a sentence', () => { expect(filterStatus(2, 4, '7d')).toBe('Showing 2 of 4 chunks, added in the last 7 days') })
})
