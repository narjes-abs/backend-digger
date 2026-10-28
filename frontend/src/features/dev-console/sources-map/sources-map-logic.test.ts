import { describe, expect, it } from 'vitest'
import type { SearchReport, VectorPoint } from '../../../api/dev-real'
import { hitRowsOf, highlightIds, parseDemo, pointIdsOf, rowOfSource, sourceOfPoint, sourceRows, toggleId, unlistedCount } from './sources-map-logic'
import { mockMap, mockSearch, mockSources } from './sources-map-mock'

const pt = (id: string, source: string | null): VectorPoint => ({ id, x: 0, y: 0, source, type: null, team: null, status: null, api_key: null, indexed_at: null, snippet: '' })
const points = [pt('1', 'a.md'), pt('2', 'a.md'), pt('3', 'b.md'), pt('4', null), pt('5', 'gone.md')]
const sources = mockSources().slice(0, 2).map((s, i) => ({ ...s, name: i === 0 ? 'a.md' : 'b.md' }))
const rows = sourceRows(sources, points)

describe('sources map logic', () => {
  it('colours a source like its biggest group of points and falls back to muted', () => {
    expect(rows[0].tone).toBe(1)
    expect(rows[1].tone).toBe(3) // ties sort by name, so '(none)' takes tone 2
    expect(sourceRows([{ ...sources[0], name: 'nothing.md' }], points)[0].tone).toBe('muted')
  })
  it('counts points of unlisted or missing sources', () => {
    expect(unlistedCount(sources, points)).toBe(2)
  })
  it('groups point ids by source name', () => {
    expect([...pointIdsOf(points, new Set(['a.md']))].sort()).toEqual(['1', '2'])
    expect(pointIdsOf(points, new Set()).size).toBe(0)
  })
  it('toggles a source without touching the old set', () => {
    const on = new Set(['x'])
    const next = toggleId(on, 'y')
    expect([...next].sort()).toEqual(['x', 'y'])
    expect(on.size).toBe(1)
    expect(toggleId(next, 'x').has('x')).toBe(false)
  })
  it('finds the source of a point', () => {
    expect(sourceOfPoint(points, '3')).toBe('b.md')
    expect(sourceOfPoint(points, '4')).toBeNull()
    expect(sourceOfPoint(points, 'zzz')).toBeNull()
  })
  it('lets hover win over selection, and selection over question hits', () => {
    const base = { points, rows, hitIds: new Set(['5']) }
    expect(highlightIds({ ...base, hover: null, selected: new Set(), hitIds: new Set() })).toBeNull()
    expect([...highlightIds({ ...base, hover: null, selected: new Set() })!]).toEqual(['5'])
    expect([...highlightIds({ ...base, hover: null, selected: new Set([rows[0].id]) })!].sort()).toEqual(['1', '2'])
    expect([...highlightIds({ ...base, hover: rows[1].id, selected: new Set([rows[0].id]) })!]).toEqual(['3'])
  })
  it('supports several selected sources at once', () => {
    const ids = highlightIds({ points, rows, hover: null, selected: new Set([rows[0].id, rows[1].id]), hitIds: new Set() })!
    expect([...ids].sort()).toEqual(['1', '2', '3'])
  })
  it('turns a report into hit rows and finds the source row of a hit', () => {
    const report = { hits: { hybrid: [{ id: '3', rank: 1, score: 0.8, source: 'b.md' }, { id: '9', rank: 2, score: 0.5, source: '' }] } } as unknown as SearchReport
    expect(hitRowsOf(report, 'hybrid')).toEqual([{ id: '3', rank: 1, score: 0.8, source: 'b.md' }, { id: '9', rank: 2, score: 0.5, source: '9' }])
    expect(hitRowsOf(report, 'keyword')).toEqual([])
    expect(rowOfSource(rows, 'b.md')?.id).toBe(rows[1].id)
  })
  it('parses the demo id from the URL and defaults to A', () => {
    expect(parseDemo('c')).toBe('c')
    expect(parseDemo('zzz')).toBe('a')
    expect(parseDemo(null)).toBe('a')
  })
  it('mock data: every point belongs to a listed source; the fake search needs no model and ranks by source name', () => {
    const map = mockMap()
    expect(unlistedCount(mockSources(), map.points)).toBe(0)
    const hits = mockSearch('refund policy', map.points, 3)
    expect(hits).toHaveLength(3)
    expect(hits[0].source).toBe('refund-policy.md')
  })
})
