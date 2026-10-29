import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WinnerTile } from '../data/WinnerTile'
import { MetricChart, ValuesTable, metricChartKind } from './MetricChart'
import type { MetricAxis, MetricSeries } from './MetricChart'
import { seriesStyle } from './chart-utils'

const axes: MetricAxis[] = [{ key: 'a', label: 'Alpha', best: 'x' }, { key: 'b', label: 'Beta', best: 'y' }, { key: 'c', label: 'Gamma', best: 'x' }]
const series = (n: number): MetricSeries[] => [
  { id: 'x', label: 'run x', style: seriesStyle(0), values: [0.9, 0.7, 0.8].slice(0, n), total: 0.8 },
  { id: 'y', label: 'run y', style: seriesStyle(1), values: [0.6, 0.8, 0.7].slice(0, n), total: 0.7 },
]
const html = (n: number, winner: string | null = 'x') => renderToStaticMarkup(<MetricChart heading="Phase" title="Demo" rowLabel="Run" axes={axes.slice(0, n)} series={series(n)} winner={winner} />)

describe('metricChartKind: the chart follows the metric count', () => {
  it('under 2 a table, 2 lines, 3 or more a radar', () => {
    expect([0, 1, 2, 3, 4, 9].map(metricChartKind)).toEqual(['table', 'table', 'line', 'radar', 'radar', 'radar'])
  })
})

describe('MetricChart', () => {
  it('1 metric: a full-row table, no chart and no chips', () => {
    const h = html(1)
    expect(h).toContain('metric-chart--table')
    expect(h).toContain('<table class="dc-table chart-values"')
    expect(h).not.toContain('<svg')
    expect(h).not.toContain('metric-chart__chips')
    expect(h).toContain('· 1 metric<')
  })
  it('1 metric: runs ranked best first with colour chip, trophy and the gap to the best in points', () => {
    const h = html(1)
    expect(h.indexOf('run x')).toBeLessThan(h.indexOf('run y'))
    expect(h).toContain('chart__swatch--series')
    expect(h).toContain('🏆 run x')
    expect(h).toContain('best</td>')
    expect(h).toContain('-30 pts')
  })
  it('2 metrics: a line chart with one chip per series, trophy on the winner', () => {
    const h = html(2)
    expect(h).toContain('role="img"')
    expect(h).not.toContain('chart-radar')
    expect(h.match(/<li title="run /g)).toHaveLength(2)
    expect(h).toContain('🏆80%')
    expect(h).toContain('· 2 metrics<')
  })
  it('3 metrics: a radar with the spread (best minus worst, in points) on each axis', () => {
    const h = html(3)
    expect(h).toContain('class="chart-radar"')
    expect(h).toContain('Alpha Δ30')
  })
  it('chips are ordered by total, high to low', () => {
    const h = renderToStaticMarkup(<MetricChart heading="P" title="t" axes={axes.slice(0, 3)} series={[...series(3)].reverse()} />)
    expect(h.indexOf('80%')).toBeLessThan(h.indexOf('70%'))
  })
})

describe('ValuesTable', () => {
  const rows = [{ id: 'x', label: 'run x', values: [0.9, 3.2] }, { id: 'y', label: 'run y', values: [0.6, 2.1] }]
  const cols: MetricAxis[] = [{ key: 'a', label: 'Alpha' }, { key: 'n', label: 'Calls', lower: true }]
  it('highlights the best value per column, never a lower-is-better one, which is shown raw', () => {
    const h = renderToStaticMarkup(<ValuesTable axes={cols} series={rows} />)
    expect(h.match(/chart-values__best/g)).toHaveLength(1)
    expect(h).toContain('>3.2<')
    expect(h).toContain('>90%<')
  })
  it('no highlight for a single row or when switched off; a missing value is a dash', () => {
    expect(renderToStaticMarkup(<ValuesTable axes={cols} series={rows.slice(0, 1)} />)).not.toContain('chart-values__best')
    expect(renderToStaticMarkup(<ValuesTable axes={cols} series={rows} highlight={false} />)).not.toContain('chart-values__best')
    expect(renderToStaticMarkup(<ValuesTable axes={cols} series={[{ id: 'z', label: 'z', values: [null, undefined] }]} />)).toContain('>–<')
  })
})

describe('WinnerTile', () => {
  it('ok tile with trophy, detail and status line; warn tone for none', () => {
    const h = renderToStaticMarkup(<WinnerTile trophy title="run x" meta="detail" note="status" noteAssistId="demo" />)
    expect(h).toContain('🏆 ')
    expect(h).toContain('data-assist-id="demo"')
    expect(h).not.toContain('ds-winner--warn')
    expect(renderToStaticMarkup(<WinnerTile tone="warn" title="none" />)).toContain('ds-winner--warn')
  })
})
