import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActionLink, RowActions } from '../actions/ActionLink'
import { Fold } from './Fold'
import { MetricRow, MetricTile } from './MetricTile'
import { ScrollList } from './ScrollList'

type Row = { id: number; name: string }
const rows: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: `Row ${i + 1}` }))
const columns = [{ key: 'name', header: 'Name', cell: (r: { name: string }) => r.name }]

describe('MetricTile', () => {
  it('renders label, value, hint, tone and passes data attributes through', () => {
    const h = renderToStaticMarkup(<MetricRow><MetricTile label="Stale" value="12%" hint="over 7 days" tone="warn" data-assist-id="kpi-stale" /></MetricRow>)
    expect(h).toContain('class="dc-kpis"')
    expect(h).toContain('data-assist-id="kpi-stale"')
    expect(h).toContain('dc-kpi__value ds-metric--warn')
    expect(h).toContain('over 7 days')
  })
  it('puts children under the value and the footer after the hint', () => {
    const h = renderToStaticMarkup(<MetricTile label="L" value={1} hint="HINT" footer={<i>FOOT</i>}><b>MID</b></MetricTile>)
    expect(h.indexOf('MID')).toBeLessThan(h.indexOf('HINT'))
    expect(h.indexOf('HINT')).toBeLessThan(h.indexOf('FOOT'))
  })
})

describe('Fold', () => {
  it('is a details element with the variants as classes', () => {
    const h = renderToStaticMarkup(<Fold strong boxed open data-assist-id="x" title="T">body</Fold>)
    expect(h).toContain('<details')
    expect(h).toContain('ds-fold--strong')
    expect(h).toContain('ds-fold--boxed')
    expect(h).toContain('data-assist-id="x"')
    expect(h).toContain('open=""')
  })
})

describe('ActionLink and RowActions', () => {
  it('colours by tone and defaults to a button that does not submit', () => {
    const h = renderToStaticMarkup(<RowActions><ActionLink tone="bad" aria-label="Remove a">Remove</ActionLink><ActionLink>Open</ActionLink></RowActions>)
    expect(h).toContain('ds-row-actions')
    expect(h).toContain('ds-action--bad')
    expect(h).toContain('ds-action--accent')
    expect(h).toContain('type="button"')
  })
})

describe('ScrollList data mode', () => {
  it('shows only one page and a "Show N more" footer when page is set', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows} rowKey={(r: Row) => r.id} columns={columns} page={2} />)
    expect(h.match(/<tr/g)).toHaveLength(3)
    expect(h).toContain('Show 2 more')
  })
  it('shows every row and no footer without page', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows} rowKey={(r: Row) => r.id} columns={columns} />)
    expect(h.match(/<tr/g)).toHaveLength(6)
    expect(h).not.toContain('Show')
  })
  it('adds an actions column, one cell per row', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows} rowKey={(r: Row) => r.id} columns={columns} actions={(r: Row) => <ActionLink aria-label={`Open ${r.name}`}>Open</ActionLink>} />)
    expect(h).toContain('>Actions<')
    expect(h.match(/ds-row-actions/g)).toHaveLength(5)
  })
  it('applies a static table width and column widths', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows} rowKey={(r: Row) => r.id} tableWidth={640} columns={[{ ...columns[0], width: 300 }]} />)
    expect(h).toContain('width:640px')
    expect(h).toContain('width:300px')
  })
  it('is a plain table without a scroll box when it fits on one page and plainWhenShort is set', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows} rowKey={(r: Row) => r.id} columns={columns} page={20} plainWhenShort />)
    expect(h).toContain('dc-table-wrap')
    expect(h).not.toContain('dc-scrollbox')
  })
  it('still wraps your own markup', () => {
    const h = renderToStaticMarkup(<ScrollList label="Own"><p>mine</p></ScrollList>)
    expect(h).toContain('dc-scrollbox')
    expect(h).toContain('mine')
  })
})
