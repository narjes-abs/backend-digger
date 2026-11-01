import { describe, expect, it } from 'vitest'
import { FRESH_LOW, FRESH_PERIOD_MS, IDENTITY, MAX_ZOOM, centeredView, freshPulse, freshPulseStep, NO_FILTER, POINT_DIM, POINT_HIDDEN, POINT_SHOWN, countBy, emptyReason, pointStates, toggleFacet, toggleSwitch, boxZoomView, clusterCentres, dotRadius, placeLabels, zoomAt, zoomLabel } from './scatter-logic'

describe('scatter logic', () => {
  it('zoomAt keeps the point under the cursor fixed and clamps', () => {
    const v = zoomAt(IDENTITY, 100, 50, 2)
    expect(v.k).toBe(2)
    expect(100 * v.k + v.tx).toBeCloseTo(100) // the point under the cursor stays at 100
    expect(zoomAt(IDENTITY, 0, 0, 1e6).k).toBe(MAX_ZOOM)
  })
  it('boxZoomView centres the rectangle and fits it', () => {
    const v = boxZoomView(IDENTITY, { x0: 100, y0: 100, x1: 200, y1: 150 }, 400, 200)
    expect(v.k).toBe(4)
    expect(150 * v.k + v.tx).toBeCloseTo(200) // rectangle centre lands in the middle
    expect(125 * v.k + v.ty).toBeCloseTo(100)
  })
  it('scaled dots grow with zoom and stay small; fixed dots do not move', () => {
    expect(dotRadius(1, true)).toBeLessThan(dotRadius(9, true))
    expect(dotRadius(1, true)).toBeLessThan(1.5)
    expect(dotRadius(100, true)).toBe(5)
    expect(dotRadius(1, false)).toBe(dotRadius(9, false))
  })
  it('cluster centres are the median per group', () => {
    const c = clusterCentres([{ x: 0, y: 0, group: 'a' }, { x: 2, y: 2, group: 'a' }, { x: 100, y: 100, group: 'a' }, { x: 5, y: 5, group: 'b' }])
    expect(c.find((m) => m.id === 'a')).toMatchObject({ x: 2, y: 2, count: 3 })
  })
  it('overlapping labels: the heavier one wins; outside labels are hidden', () => {
    const shown = placeLabels([
      { id: 'big', x: 100, y: 50, w: 80, h: 14, weight: 10 },
      { id: 'small', x: 120, y: 52, w: 80, h: 14, weight: 1 },
      { id: 'far', x: 300, y: 50, w: 80, h: 14, weight: 1 },
      { id: 'out', x: 5, y: 50, w: 80, h: 14, weight: 5 },
    ], 400, 200)
    expect([...shown].sort()).toEqual(['big', 'far'])
  })
  it('zoom readout', () => {
    expect(zoomLabel(1)).toBe('1.0x')
    expect(zoomLabel(12.4)).toBe('12x')
  })
})

describe('facet filtering', () => {
  const all = ['a', 'b', 'c']
  it('toggleFacet isolates from "all", adds and removes, and returns to "all"', () => {
    const one = toggleFacet(null, 'a', all)
    expect([...(one ?? [])]).toEqual(['a'])
    expect([...(toggleFacet(one, 'b', all) ?? [])].sort()).toEqual(['a', 'b'])
    expect(toggleFacet(one, 'a', all)).toBeNull()
    expect(toggleFacet(new Set(['a', 'b']), 'c', all)).toBeNull()
    expect(toggleFacet(null, 'a', ['a'])).toBeNull()
  })
  const pts = [
    { group: 'g1', type: 'json', status: 'indexed' },
    { group: 'g1', type: 'md', status: 'duplicate' },
    { group: 'g2', type: 'json', status: 'failed' },
    { group: 'g2', type: 'txt' },
  ]
  const bad = new Set(['failed', 'flagged', 'duplicate'])
  it('shows every point with no filter', () => {
    expect([...pointStates(pts, NO_FILTER, bad)]).toEqual([POINT_SHOWN, POINT_SHOWN, POINT_SHOWN, POINT_SHOWN])
  })
  it('dims what is outside the type or folder selection', () => {
    expect([...pointStates(pts, { ...NO_FILTER, types: new Set(['json']) }, bad)]).toEqual([POINT_SHOWN, POINT_DIM, POINT_SHOWN, POINT_DIM])
    expect([...pointStates(pts, { ...NO_FILTER, groups: new Set(['g2']) }, bad)]).toEqual([POINT_DIM, POINT_DIM, POINT_SHOWN, POINT_SHOWN])
  })
  it('a status switched off hides only its own dots, healthy and other statuses stay', () => {
    expect([...pointStates(pts, { ...NO_FILTER, statuses: new Set(['duplicate']) }, bad)]).toEqual([POINT_SHOWN, POINT_SHOWN, POINT_HIDDEN, POINT_SHOWN])
    expect([...pointStates(pts, { ...NO_FILTER, statuses: new Set() }, bad)]).toEqual([POINT_SHOWN, POINT_HIDDEN, POINT_HIDDEN, POINT_SHOWN])
  })
  it('toggleSwitch flips one chip without touching the others', () => {
    const all = ['failed', 'flagged', 'duplicate']
    expect([...(toggleSwitch(null, 'flagged', all) as Set<string>)]).toEqual(['failed', 'duplicate'])
    expect([...(toggleSwitch(new Set(['failed', 'duplicate']), 'failed', all) as Set<string>)]).toEqual(['duplicate'])
    expect(toggleSwitch(new Set(['failed', 'duplicate']), 'flagged', all)).toBeNull()
    expect([...(toggleSwitch(new Set(['failed']), 'failed', all) as Set<string>)]).toEqual([])
  })
  it('hide healthy removes indexed and status-less points, keeps the rest', () => {
    expect([...pointStates(pts, { ...NO_FILTER, hideHealthy: true }, bad)]).toEqual([POINT_HIDDEN, POINT_SHOWN, POINT_SHOWN, POINT_HIDDEN])
  })
  it('countBy counts per value and skips points without the field', () => {
    expect(Object.fromEntries(countBy(pts, 'status'))).toEqual({ indexed: 1, duplicate: 1, failed: 1 })
    expect(Object.fromEntries(countBy(pts, 'group'))).toEqual({ g1: 2, g2: 2 })
  })
})

describe('centeredView', () => {
  it('puts the pixel in the middle of the box', () => {
    const v = centeredView(100, 50, 800, 520, 3)
    expect(100 * v.k + v.tx).toBeCloseTo(400)
    expect(50 * v.k + v.ty).toBeCloseTo(260)
    expect(v.k).toBe(3)
  })
})

describe('freshPulse', () => {
  it('starts at full, dips to the low point at half a period and is back at full', () => {
    expect(freshPulse(0)).toBeCloseTo(1)
    expect(freshPulse(FRESH_PERIOD_MS / 2)).toBeCloseTo(FRESH_LOW)
    expect(freshPulse(FRESH_PERIOD_MS)).toBeCloseTo(1)
  })
  it('repeats every period and stays between low and full', () => {
    expect(freshPulse(300)).toBeCloseTo(freshPulse(300 + 5 * FRESH_PERIOD_MS))
    for (let t = 0; t < 3000; t += 37) { const a = freshPulse(t); expect(a).toBeGreaterThanOrEqual(FRESH_LOW - 1e-9); expect(a).toBeLessThanOrEqual(1) }
  })
  it('is symmetric around the low point', () => {
    expect(freshPulse(300)).toBeCloseTo(freshPulse(FRESH_PERIOD_MS - 300))
  })
  it('is a still full ring with reduced motion', () => {
    expect(freshPulse(FRESH_PERIOD_MS / 2, true)).toBe(1)
    expect(freshPulseStep(FRESH_PERIOD_MS / 2, true)).toBe(1)
  })
  it('steps in 2 percent so the canvas redraws rarely', () => {
    const v = freshPulseStep(FRESH_PERIOD_MS / 2)
    expect(v).toBeGreaterThanOrEqual(0.44)
    expect(v).toBeLessThanOrEqual(0.46)
    expect(Math.round(v * 50)).toBeCloseTo(v * 50)
  })
})

describe('emptyReason', () => {
  const unhealthy = new Set(['flagged', 'duplicate'])
  const all = [{ group: 'a', status: 'flagged' }, { group: 'a', status: 'duplicate' }]
  const reason = (pts: Array<{ group: string; status?: string }>, f: Parameters<typeof pointStates>[1]) => emptyReason(pts, f, unhealthy, pointStates(pts, f, unhealthy))
  it('is null while something is shown, or there are no points at all', () => {
    expect(reason(all, NO_FILTER)).toBeNull()
    expect(reason([], NO_FILTER)).toBeNull()
    expect(reason([{ group: 'a' }, ...all], { ...NO_FILTER, statuses: new Set() })).toBeNull() // healthy dots stay when every status chip is off
  })
  it('names switching every status off when only unhealthy points exist', () => {
    expect(reason(all, { ...NO_FILTER, statuses: new Set() })).toBe('Nothing to show: all statuses are switched off')
  })
  it('names hidden healthy chunks, alone or with all statuses off', () => {
    expect(reason([{ group: 'a' }], { ...NO_FILTER, hideHealthy: true })).toMatch(/healthy chunks are hidden/)
    expect(reason([{ group: 'a' }, ...all], { ...NO_FILTER, hideHealthy: true, statuses: new Set() })).toMatch(/all statuses are switched off and healthy/)
  })
  it('falls back to the type, category and status wording when only dimmed points are left', () => {
    expect(reason([{ group: 'a' }], { ...NO_FILTER, groups: new Set(['b']) })).toMatch(/no chunk matches/)
  })
})
