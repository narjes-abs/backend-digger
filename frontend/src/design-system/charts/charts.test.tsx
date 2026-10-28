import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MultiLineChart, cardLeft, columnAt, stepColumn } from './MultiLineChart'
import { PairedBars } from './PairedBars'
import { MIN_RADAR_AXES, Radar, zoomRange } from './Radar'
import { TrendChart } from './TrendChart'
import { labelShown, seriesStyle } from './chart-utils'

describe('line chart interaction helpers', () => {
  it('stepColumn: arrows move and clamp, first press from nothing, Escape clears', () => {
    expect(stepColumn(null, 'ArrowRight', 4)).toBe(0)
    expect(stepColumn(null, 'ArrowLeft', 4)).toBe(3)
    expect(stepColumn(1, 'ArrowRight', 4)).toBe(2)
    expect(stepColumn(3, 'ArrowRight', 4)).toBe(3)
    expect(stepColumn(0, 'ArrowLeft', 4)).toBe(0)
    expect(stepColumn(2, 'Escape', 4)).toBeNull()
    expect(stepColumn(2, 'a', 4)).toBe(2)
    expect(stepColumn(null, 'ArrowRight', 0)).toBeNull()
  })
  it('columnAt: the column under a pointer x, clamped to the plot', () => {
    expect(columnAt(35, 30, 50, 4)).toBe(0)
    expect(columnAt(30 + 50 * 2 + 1, 30, 50, 4)).toBe(2)
    expect(columnAt(0, 30, 50, 4)).toBe(0)
    expect(columnAt(999, 30, 50, 4)).toBe(3)
  })
  it('cardLeft: beside the guide, flips to the left near the edge, never leaves the box', () => {
    expect(cardLeft(100, 200, 600)).toBe(110)
    expect(cardLeft(500, 200, 600)).toBe(290)
    expect(cardLeft(10, 200, 150)).toBe(0)
  })
})

const axes = [{ key: 'a', label: 'Alpha', min: 0.6, best: 's1' }, { key: 'b', label: 'Beta', min: 0.6, best: 's2' }, { key: 'c', label: 'Gamma', min: 0.6, best: 's1' }]
const series = [
  { id: 's1', label: 'one', style: seriesStyle(0), values: [0.9, 0.7, 0.8] },
  { id: 's2', label: 'two', style: seriesStyle(1), values: [0.6, 0.8, null] },
]

describe('Radar', () => {
  it('needs 3 axes, draws one polygon per complete series plus the dashed minimum, rings the best points', () => {
    expect(MIN_RADAR_AXES).toBe(3)
    const h = renderToStaticMarkup(<Radar title="T" axes={axes} series={series} winner="s1" />)
    expect(h).toContain('class="chart-radar"')
    expect(h.match(/<polygon class="chart__min"/g)).toHaveLength(1)
    expect(h.match(/chart__best-ring/g)).toHaveLength(2) // s1 best on a and c; s2 is incomplete so it draws nothing
    expect(h).toContain('chart__halo')
    expect(h).toContain('one: Alpha 90%, Beta 70%, Gamma 80%')
  })
  it('hides a hidden series and fades the others when one is hovered', () => {
    const h = renderToStaticMarkup(<Radar title="T" axes={axes} series={[series[0], { ...series[1], values: [0.6, 0.8, 0.7] }]} hidden={new Set(['s1'])} hot="s2" />)
    expect(h.match(/chart-series/g)).toHaveLength(1)
    expect(h).not.toContain('chart--fade')
  })
  it('zoomRange fits the data in 5% steps and is at least 15 points tall', () => {
    expect(zoomRange([0.62, 0.64])).toEqual({ lo: 0.6, hi: 0.75 })
    expect(zoomRange([])).toEqual({ lo: 0, hi: 1 })
  })
})

describe('MultiLineChart', () => {
  it('draws the lines, the minimum and no card without a card prop', () => {
    const h = renderToStaticMarkup(<MultiLineChart title="L" height={200} winner="s1" best={{ a: 's1' }} groups={[{ key: 'a', label: 'A', min: 0.6 }, { key: 'b', label: 'B', min: 0.6 }, { key: 'c', label: 'C' }]} series={series} />)
    expect(h).toContain('aria-label="L"')
    expect(h).toContain('<polyline class="chart__min"')
    expect(h).toContain('chart--fade')
  })
})

describe('TrendChart and PairedBars', () => {
  it('trend: a target line and a ring on the best point', () => {
    const h = renderToStaticMarkup(<TrendChart title="T" target={0.8} best={1} points={[{ run_id: 'a', label: 'a', value: 0.7 }, { run_id: 'b', label: 'b', value: 0.9 }]} />)
    expect(h).toContain('chart__target')
    expect(h).toContain('best 0.90')
  })
  it('paired: a bar per value and a dash for a missing one', () => {
    const h = renderToStaticMarkup(<PairedBars title="P" nameA="A" nameB="B" items={[{ label: 'm', a: 0.5, b: null }]} />)
    expect(h.match(/<rect/g)).toHaveLength(1)
    expect(h).toContain('>–<')
  })
})

describe('axis labels', () => {
  const shown = (n: number, fit: number) => Array.from({ length: n }, (_, i) => i).filter(labelShown(n, fit))
  it('thins out evenly to 2..7 labels and always ends on the newest point', () => {
    for (const [n, fit] of [[14, 5], [14, 1], [14, 0], [30, 5], [30, 40], [7, 3], [24, 40]]) {
      const at = shown(n, fit)
      expect(at.length).toBeGreaterThanOrEqual(2)
      expect(at.length).toBeLessThanOrEqual(7)
      expect(at[at.length - 1]).toBe(n - 1)
      const gaps = new Set(at.slice(1).map((v, i) => v - at[i]))
      expect(gaps.size).toBe(1)
    }
  })
  it('shows every label when they fit', () => {
    expect(shown(5, 9)).toEqual([0, 1, 2, 3, 4])
  })
})
