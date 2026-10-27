import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChartLegend } from './ChartLegend'
import { HoverCard } from './HoverCard'
import { seriesColor, seriesStyle } from './chart-utils'

describe('seriesColor', () => {
  it('gives every series its own hue, for any number of series, from theme tokens', () => {
    const c = Array.from({ length: 30 }, (_, i) => seriesColor(i))
    expect(new Set(c).size).toBe(30)
    expect(c[0]).toContain('var(--run-s)')
    expect(seriesStyle(0)).toHaveProperty('--series')
  })
})

describe('ChartLegend', () => {
  const items = [{ id: 'a', label: 'run a', sub: 'J: sgl', style: seriesStyle(0), value: '83%' }, { id: 'b', label: 'run b', style: seriesStyle(1) }]
  const html = (hidden: string[]) => renderToStaticMarkup(<ChartLegend label="Runs" items={items} hidden={new Set(hidden)} onToggle={() => {}} onAll={() => {}} onNone={() => {}} />)
  it('is a checkbox per item with All / None and a shown counter', () => {
    const h = html([])
    expect(h.match(/type="checkbox"/g)).toHaveLength(2)
    expect(h).toContain('2 of 2 shown')
    expect(h).toContain('>All</button>')
  })
  it('dims and unticks a hidden item', () => {
    const h = html(['b'])
    expect(h).toContain('1 of 2 shown')
    expect(h).toContain('is-off')
  })
})

describe('HoverCard', () => {
  it('lists a colour cube and value per series with optional tag, note and footer', () => {
    const h = renderToStaticMarkup(<HoverCard title="MRR" left={10} top={4} width={200} rows={[{ id: 'a', style: seriesStyle(0), value: '83%', tag: <i>best</i>, note: '-2 pts' }]} footer="minimum 60%" />)
    expect(h).toContain('MRR')
    expect(h).toContain('83%')
    expect(h).toContain('-2 pts')
    expect(h).toContain('minimum 60%')
  })
})
