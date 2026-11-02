import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActionLink, RowActions } from '../actions/ActionLink'
import { Fold } from './Fold'
import { MetricRow, MetricTile } from './MetricTile'
import { ScrollList } from './ScrollList'
import { RunLabel } from './RunLabel'
import { DetailPanel } from './DetailPanel'
import { NodeChip } from './NodeChip'
import { JobProgress } from './JobProgress'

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
  it('keeps its fixed height however few rows there are', () => {
    const h = renderToStaticMarkup(<ScrollList label="L" rows={rows.slice(0, 1)} rowKey={(r: Row) => r.id} columns={columns} page={20} height={300} />)
    expect(h).toContain('dc-scrollbox')
    expect(h).toContain('height:300px')
    expect(h).not.toContain('max-height')
  })
  it('still wraps your own markup', () => {
    const h = renderToStaticMarkup(<ScrollList label="Own"><p>mine</p></ScrollList>)
    expect(h).toContain('dc-scrollbox')
    expect(h).toContain('mine')
  })
})

describe('RunLabel', () => {
  it('shows who, run and phase; a button only with onClick; a dash without a run', () => {
    const tag = renderToStaticMarkup(<RunLabel run_id="r1" run_name="Ingest" source="console" phase="Embedding" />)
    expect(tag).toContain('dev | Ingest | Embedding')
    expect(tag).not.toContain('<button')
    expect(renderToStaticMarkup(<RunLabel run_id="r1" run_name="Search" source="user" onClick={() => undefined} />)).toContain('<button')
    expect(renderToStaticMarkup(<RunLabel />)).toContain('>-<')
  })
})

describe('DetailPanel', () => {
  it('renders title, kind, close button and footer; no close button without onClose', () => {
    const h = renderToStaticMarkup(<DetailPanel title="T1" kind="source" onClose={() => undefined} footer={<i>FOOT</i>} data-assist-id="dp"><b>BODY</b></DetailPanel>)
    expect(h).toContain('dc-card ds-detail')
    expect(h).toContain('data-assist-id="dp"')
    expect(h).toContain('source')
    expect(h).toContain('aria-label="Close"')
    expect(h.indexOf('BODY')).toBeLessThan(h.indexOf('FOOT'))
    expect(renderToStaticMarkup(<DetailPanel title="T" />)).not.toContain('ds-detail__close')
  })
})

describe('NodeChip', () => {
  it('shows dot colour from the tone, label, tag and warn border', () => {
    const h = renderToStaticMarkup(<NodeChip tone={2} label="doc" tag="0.8" warn onClick={() => undefined} />)
    expect(h).toContain('var(--chart-2)')
    expect(h).toContain('ds-node-chip--warn')
    expect(h).toContain('0.8')
    expect(h).toContain('type="button"')
    expect(h).not.toContain('disabled')
  })
  it('is inert without onClick and defaults to the muted tone', () => {
    const h = renderToStaticMarkup(<NodeChip label="x" />)
    expect(h).toContain('disabled')
    expect(h).toContain('var(--text-faint)')
  })
})

describe('JobProgress', () => {
  it('shows the tag, the plain sentence as a polite status, and the bar position', () => {
    const h = renderToStaticMarkup(<JobProgress state="running" total={1149} done={320} failed={0} left={829} title="Removing duplicates" />)
    expect(h).toContain('Removing duplicates')
    expect(h).toContain('>running<')
    expect(h).toMatch(/role="status" aria-live="polite">Running 1149 - 320 done, 829 left</)
    expect(h).toContain('aria-valuenow="28"')
    expect(h).not.toContain('ds-job__failures')
  })
  it('says Queued before anything is done', () => {
    expect(renderToStaticMarkup(<JobProgress state="queued" total={4} done={0} failed={0} left={4} />)).toContain('Queued 4 - 0 done, 4 left')
  })
  it('lists the failures when it ended with some, with the actions slot beside the tag', () => {
    const h = renderToStaticMarkup(<JobProgress state="done_with_failures" total={5} done={2} failed={3} left={0} actions={<button type="button">Dismiss</button>} failures={[{ label: 'Remove a.md', message: 'is being indexed', count: 3 }]} />)
    expect(h).toContain('Done - 2 done, 3 failed')
    expect(h).toContain('done, 3 failed</span>')
    expect(h).toContain('Remove a.md: is being indexed (3 failed)')
    expect(h).toContain('Dismiss')
    expect(h).toContain('ds-job__fill--failed')
  })
})
