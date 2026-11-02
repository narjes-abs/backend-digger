import { useState } from 'react'
import { FeatureCard, Hero, AccessPending, AuthCard, ActionLink, AdvancedFold, BarChart, CheckChip, ConfirmDialog, Delta, LineChart, Ring, Sparkline, StackedBar, StageStrip, Callout, ChartBoard, ChartLegend, LegendKeys, LegendPanel, MetricChart, MetricChartGrid, WinnerTile, useSeriesVisibility, CompactRow, DeleteConfirm, DeleteLink, Fold, HoverCard, Legend, MetricRow, MetricTile, MultiLineChart, PairedBars, Radar, TrendChart, SwatchList, StatusTag, RunLabel, DetailPanel, NodeChip, seriesStyle, InfoIcon, NumberField, Segmented, Switch, Checkbox, ScrollList, Tile, TileGrid, RowActions, TypeToConfirmDialog, ProgressBar, JobProgress } from '../../design-system'

const SWATCHES = ['--ground', '--surface', '--surface-glass', '--surface-raised', '--accent', '--ok', '--warn', '--bad', '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6']
const CATEGORIES = [['foundations', 'Foundations'], ['data', 'Data'], ['fields', 'Fields and actions'], ['lists', 'Lists'], ['charts', 'Charts']] as const
const SWATCH_ITEMS = [
  { id: 'a', label: 'refund-policy.md', tone: 1 as const, tag: <StatusTag tone="ok">indexed</StatusTag>, meta: '42 chunks' },
  { id: 'b', label: 'checkout-api.json', tone: 2 as const, tag: <StatusTag tone="warn">stale</StatusTag>, meta: '18 chunks' },
  { id: 'c', label: 'errors.txt', tone: 'muted' as const, tag: <StatusTag tone="bad">failed</StatusTag>, meta: '0 chunks' },
]
const ROWS = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Row ${i + 1}` }))

const DEMO_AXES = [{ key: 'hit', label: 'Hit', min: 0.6, best: 'run a' }, { key: 'mrr', label: 'MRR', min: 0.6, best: 'run b' }, { key: 'recall', label: 'Recall', min: 0.6, best: 'run a' }]
const DEMO_SERIES = [
  { id: 'run a', label: 'run a', style: seriesStyle(0), values: [0.92, 0.7, 0.85] },
  { id: 'run b', label: 'run b', style: seriesStyle(1), values: [0.78, 0.81, 0.7] },
]

const DEMO_AXES_FULL = DEMO_AXES.map((a) => ({ ...a, best: a.best as string }))
const demoSeries = (n: number) => DEMO_SERIES.map((s, i) => ({ ...s, total: i ? 0.76 : 0.82, values: s.values.slice(0, n) }))

/** Live catalogue of the design system (route /dev/design-system). Each block is the shared component, not a copy. */
export function DesignSystemPage() {
  const [num, setNum] = useState<number>(5)
  const [segMode, setSegMode] = useState<'profile' | 'custom'>('profile')
  const [hideHealthy, setHideHealthy] = useState(false)
  const [checkAll, setCheckAll] = useState(false)
  const [swatchOn, setSwatchOn] = useState<ReadonlySet<string>>(new Set(['a']))
  const [armed, setArmed] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [typeOpen, setTypeOpen] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const board = useSeriesVisibility()
  const [mode, setMode] = useState('top')
  const legend = ['run a', 'run b', 'run c', 'run d', 'run e', 'run f', 'run g', 'run h'].map((label, i) => ({ id: label, label, sub: 'J: sgl · gpt-5-mini', style: seriesStyle(i), value: `${90 - i * 4}%` }))
  const toggle = (id: string) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n })
  return (
    <div className="dc-page">
      <div className="dc-page__head">
        <div>
          <h1 className="dc-page__title">Design system</h1>
          <p className="dc-page__sub">Reuse these. Need something new? Add it to src/design-system first. Rules: docs/ui-preferences.md.</p>
        </div>
      </div>

      <nav className="dc-row" aria-label="Categories">
        {CATEGORIES.map(([id, label]) => <a key={id} className="dc-tag" href={`#ds-${id}`}>{label}</a>)}
      </nav>

      <h2 className="dc-section" id="ds-foundations">Foundations</h2>
      <TileGrid balanced>
        <Tile title="Tokens">
          <div className="dc-row">
            {SWATCHES.map((t) => (
              <span key={t} className="dc-tag" style={{ borderColor: 'var(--edge-strong)' }}>
                <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 3, background: `var(${t})`, marginRight: 6, border: '1px solid var(--edge-strong)' }} />{t}
              </span>
            ))}
          </div>
        </Tile>
        <Tile title="TileGrid, Tile">
          <p className="dc-muted">Stacked below 880 px, 12 columns from 880 px, three balanced columns from 1100 px (<code>balanced</code>); <code>tileAt(start, span)</code> places a tile. This page uses it.</p>
        </Tile>
        <Tile title="AuthCard">
          <p className="dc-muted">Centres Clerk's SignIn / SignUp (or a notice) on the app background; pass <code>authAppearance</code> to the Clerk component so its colours follow the tokens. Used by /sign-in, /sign-up and the no-access notice.</p>
          <AuthCard inline><Callout tone="bad" role="alert">You do not have access to the developer console.</Callout></AuthCard>
        </Tile>
        <Tile title="AccessPending">
          <AuthCard inline><AccessPending email="you@example.com" onCheck={() => undefined} onBack={() => undefined} /></AuthCard>
        </Tile>
        <Tile title="Hero">
          <Hero tag="Demo" title="A headline that says the value" actions={<button type="button" className="dc-btn dc-btn--primary">Primary</button>} visual={<Callout tone="info" compact>Visual slot</Callout>}>One short paragraph under the headline.</Hero>
        </Tile>
        <Tile title="FeatureCard">
          <div className="dc-row">
            {([1, 2, 3] as const).map((n) => <FeatureCard key={n} tone={n} title={`Tone ${n}`}>Short text.</FeatureCard>)}
            <FeatureCard title="Accent (no tone)">Short text.</FeatureCard>
          </div>
        </Tile>
        <Tile title="Callout">
          <div className="dc-stack">
            <Callout icon="&#128274;" actions={<button type="button" className="dc-btn dc-btn--sm">Action</button>}>Warn (default): attention note with a coloured left bar.</Callout>
            <Callout tone="ok">Ok tone.</Callout>
            <Callout tone="bad" role="alert">Bad tone, blocking problem.</Callout>
            <Callout tone="info" compact>Info, compact.</Callout>
          </div>
        </Tile>
      </TileGrid>

      <h2 className="dc-section" id="ds-data">Data</h2>
      <TileGrid balanced>
        <Tile title="MetricRow, MetricTile">
          <MetricRow>
            <MetricTile label="Chunks" value={1240} />
            <MetricTile label="Stale share" value="12%" hint="indexed more than 7 days ago" tone="warn" />
            <MetricTile label="Failing" value={0} tone="ok" />
          </MetricRow>
        </Tile>
        <Tile title="Fold, Legend">
          <div className="dc-stack">
            <Fold title="Fold (muted title)">Content that stays reachable but folded.</Fold>
            <Fold strong title="Fold (strong title)">Same, for a fold inside a card.</Fold>
            <Legend label="Legend" items={[{ label: 'docs', tone: 1, count: 12 }, { label: 'stale, greyed', swatch: 'faint' }, { label: 'near-duplicate, circled', swatch: 'ring' }]} />
          </div>
        </Tile>
        <Tile title="SwatchList, StatusTag">
          <div className="dc-stack">
            <SwatchList label="Demo sources" items={SWATCH_ITEMS} selected={swatchOn} onToggle={(id) => setSwatchOn((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })} />
            <SwatchList inline label="Demo sources (inline)" items={SWATCH_ITEMS} selected={swatchOn} onToggle={() => undefined} />
            <SwatchList inline label="Demo sources (with a remove action)" items={SWATCH_ITEMS.map((it) => ({ ...it, action: { label: `Remove ${it.label}`, onClick: () => undefined } }))} selected={swatchOn} onToggle={() => undefined} />
            <SwatchList inline label="Demo sources (remove action switched off)" items={SWATCH_ITEMS.map((it) => ({ ...it, action: { label: `Remove ${it.label}`, onClick: () => undefined, disabled: 'A removal is running. Wait until it has finished.' } }))} selected={swatchOn} onToggle={() => undefined} />
          </div>
        </Tile>
        <Tile title="ProgressBar">
          <div className="dc-stack">
            <ProgressBar label="Documents removed" value={12} max={40} detail="Deleting documents" />
            <ProgressBar label="Waiting to start" value={0} max={0} detail="Total not known yet" />
          </div>
        </Tile>
        <Tile title="JobProgress">
          <div className="dc-stack">
            <JobProgress title="Removing duplicates" state="queued" total={1149} done={0} failed={0} left={1149} />
            <JobProgress title="Removing duplicates" state="running" total={1149} done={320} failed={3} left={826} />
            <JobProgress title="Removing duplicates" state="done_with_failures" total={1149} done={1146} failed={3} left={0}
              actions={<ActionLink>Dismiss</ActionLink>} failures={[{ label: 'Remove ssh_keys.md', message: 'is being indexed', count: 1 }, { label: 'Remove 50 duplicate chunks', message: 'the chunks changed since the preview', count: 2 }]} />
          </div>
        </Tile>
        <Tile title="ScatterMap">
          <p className="dc-muted">Canvas scatter with zoom tools, legend, labels and a filter panel (Type, Category, Status chips and a "hide healthy" switch).</p>
        </Tile>
        <Tile title="Switch">
          <Switch label="hide healthy" checked={hideHealthy} onChange={setHideHealthy} />
        </Tile>
        <Tile title="Checkbox">
          <div className="dc-row">
            <Checkbox label="Select all" checked={checkAll} onChange={setCheckAll} />
            <Checkbox label="Row 1" hideLabel checked={checkAll} onChange={setCheckAll} />
            <Checkbox label="Some selected" indeterminate checked={false} onChange={() => undefined} />
          </div>
        </Tile>
        <Tile title="DetailPanel, NodeChip">
          <DetailPanel title="refund-policy.md" kind="source" onClose={() => undefined} footer={<><NodeChip tone={1} label="checkout-api.json" tag="0.82" onClick={() => undefined} /><NodeChip tone="warn" warn label="errors.txt" tag="0.31" onClick={() => undefined} /><NodeChip tone="muted" label="inert chip" /></>}>
            <span>42 chunks, last indexed yesterday.</span>
          </DetailPanel>
        </Tile>
        <Tile title="RunLabel">
          <div className="dc-row">
            <RunLabel run_id="r1" run_name="New Run" source="console" />
            <RunLabel run_id="r2" run_name="Search" source="user" onClick={() => undefined} />
            <RunLabel run_id="r3" areas={['ingest']} />
            <RunLabel run_id="r4" />
            <RunLabel />
          </div>
        </Tile>
        <Tile title="ChartLegend (+ seriesStyle)">
          <ChartLegend label="Demo series" items={legend} hidden={hidden} onToggle={toggle} onAll={() => setHidden(new Set())} onNone={() => setHidden(new Set(legend.map((l) => l.id)))} height={220} />
        </Tile>
      </TileGrid>

      <h2 className="dc-section" id="ds-fields">Fields and actions</h2>
      <TileGrid balanced>
        <Tile title="NumberField, InfoIcon, CompactRow, AdvancedFold">
          <CompactRow>
            <label className="dc-field">Top K <InfoIcon text="Full help text sits behind the i icon." /><NumberField value={num} onChange={setNum} min={1} max={20} showRange /></label>
            <label className="dc-field">Threshold<NumberField value={0.5} onChange={() => {}} min={0} max={1} step={0.05} showRange /></label>
          </CompactRow>
          <AdvancedFold count={2}>
            <label className="dc-field">Extra A<NumberField value={1} onChange={() => {}} min={0} max={9} /></label>
            <label className="dc-field">Extra B<NumberField value={2} onChange={() => {}} min={0} max={9} /></label>
          </AdvancedFold>
        </Tile>
        <Tile title="Segmented, ds-dim">
          <div className="dc-stack">
            <Segmented label="Demo mode" options={[{ value: 'profile', label: 'Profile' }, { value: 'custom', label: 'Custom' }]} value={segMode} onChange={setSegMode} />
            <div className={segMode === 'profile' ? '' : 'ds-dim'} inert={segMode !== 'profile'}><label className="dc-field">Profile<select className="dc-input"><option>default</option></select></label></div>
            <div className={segMode === 'custom' ? '' : 'ds-dim'} inert={segMode !== 'custom'}><label className="dc-field">Hits (k)<select className="dc-input"><option>5</option></select></label></div>
          </div>
        </Tile>
        <Tile title="DeleteConfirm, DeleteLink, ActionLink">
          <div className="dc-stack">
            <DeleteConfirm name="demo" noun="run" armed={armed} error={failed} onArm={() => { setFailed(null); setArmed(true) }} onCancel={() => setArmed(false)}
              onConfirm={() => { setArmed(false); setFailed('Delete failed (demo error line).') }} />
            <RowActions>
              <ActionLink>Open</ActionLink>
              <ActionLink tone="warn">Pause</ActionLink>
              <ActionLink tone="ok">Resume</ActionLink>
              <DeleteLink name="demo" noun="run" onConfirm={() => undefined} />
            </RowActions>
          </div>
        </Tile>
      </TileGrid>

      <h2 className="dc-section" id="ds-lists">Lists</h2>
      <TileGrid>
        <Tile title="ScrollList: plain, paged with actions">
          <p className="dc-muted">One component, everything optional: <code>page</code> = records before "Show N more", <code>actions</code> = coloured-text column, <code>tableWidth</code> / column <code>width</code> = static layout. Own markup: wrap it and pass <code>useShown</code>.</p>
          <ScrollList label="Paged, 8 records at a time, with actions" height={220} page={8} rows={ROWS} rowKey={(r) => r.id}
            columns={[{ key: 'id', header: '#', width: 60, cell: (r) => r.id }, { key: 'name', header: 'Name', cell: (r) => r.name }]}
            actions={(r) => (<>
              <ActionLink aria-label={`Open ${r.name}`}>Open</ActionLink>
              <ActionLink tone="warn" aria-label={`Pause ${r.name}`}>Pause</ActionLink>
              <DeleteLink name={r.name} onConfirm={() => undefined} />
            </>)} />
        </Tile>
        <Tile title="Delta, CheckChip, ConfirmDialog, TypeToConfirmDialog">
          <div className="dc-row">
            <Delta current={82} compare={{ prev: 76.5, better: 'higher', unit: 'pp' }} />
            <CheckChip status="pass" />
            <CheckChip status="retried" />
            <button type="button" className="dc-btn dc-btn--sm" onClick={() => setConfirmOpen(true)}>Open dialog</button>
            <button type="button" className="dc-btn dc-btn--sm dc-btn--danger" onClick={() => setTypeOpen(true)}>Open type-to-confirm</button>
          </div>
          <TypeToConfirmDialog open={typeOpen} title="Remove demo?" expected="demo" danger confirmLabel="Remove" onConfirm={() => setTypeOpen(false)} onCancel={() => setTypeOpen(false)}>This cannot be undone. The Remove button unlocks when the name matches.</TypeToConfirmDialog>
          <ConfirmDialog open={confirmOpen} title="Demo dialog" onConfirm={() => setConfirmOpen(false)} onCancel={() => setConfirmOpen(false)}>Modal confirm; Escape and the backdrop cancel.</ConfirmDialog>
        </Tile>
        <Tile title="ScrollList: fixed width, no extras">
          <ScrollList label="Fixed table width 640 px, scrolls sideways" height={140} tableWidth={640} rows={ROWS.slice(0, 3)} rowKey={(r) => r.id}
            columns={[{ key: 'id', header: '#', width: 60, cell: (r) => r.id }, { key: 'name', header: 'Name', width: 300, cell: (r) => r.name }, { key: 'note', header: 'Note', cell: () => 'Static widths per use' }]}
            actions={(r) => <ActionLink aria-label={`Open ${r.name}`}>Open</ActionLink>} />
          <ScrollList label="Plain: all rows" height={140} rows={ROWS.slice(0, 3)} rowKey={(r) => r.id}
            columns={[{ key: 'id', header: '#', width: 60, cell: (r) => r.id }, { key: 'name', header: 'Name', cell: (r) => r.name }]} />
        </Tile>
      </TileGrid>

      <h2 className="dc-section" id="ds-charts">Charts</h2>
      <TileGrid>
        <WinnerTile trophy title="run a" meta="model-x · Overall over 3 metrics 82% · $0.01 per question · passes all metrics" note="Winner on 3 metrics: Best: run a · 82%" />
        <WinnerTile tone="warn" title="No run passes all metrics" meta="Best overall: run b (model-y), Overall over 3 metrics 70%" />
        <Tile title="HoverCard">
          <div style={{ position: 'relative', height: 120 }}>
            <HoverCard title="MRR" left={8} top={4} width={220} rows={legend.slice(0, 3).map((l, i) => ({ id: l.id, style: l.style, value: l.value, tag: i === 0 ? <span className="dc-tag dc-tag--ok">best</span> : undefined, note: i ? `-${i * 4} pts` : '' }))} footer="minimum 60%" />
          </div>
        </Tile>
        <Tile title="Radar (a 2-metric phase adds Overall as the third axis)">
          <Radar title="Demo radar" axes={DEMO_AXES} series={DEMO_SERIES} winner="run a" />
        </Tile>
        <Tile title="MultiLineChart">
          <MultiLineChart title="Demo lines" height={260} winner="run a" best={{ hit: 'run a', mrr: 'run b' }} groups={DEMO_AXES.map((a) => ({ key: a.key, label: a.label, min: a.min }))} series={DEMO_SERIES.map((s) => ({ id: s.id, style: s.style, values: s.values }))}
            card={(gi) => ({ title: DEMO_AXES[gi].label, rows: DEMO_SERIES.map((s) => ({ id: s.id, style: s.style, value: `${Math.round((s.values[gi] ?? 0) * 100)}%` })), footer: 'minimum 60%' })} />
        </Tile>
        <Tile title="MetricChart: 1 metric = table, 2 = lines, 3+ = radar" style={{ gridColumn: '1 / -1' }}>
          <MetricChartGrid>
            {[1, 2, 3].map((n) => (
              <MetricChart key={n} heading={['Table', 'Lines', 'Radar'][n - 1]} title={`Demo ${n} metrics`} axes={DEMO_AXES_FULL.slice(0, n)} series={demoSeries(n)} winner="run a" />
            ))}
          </MetricChartGrid>
        </Tile>
        <Tile title="ChartBoard + LegendPanel + LegendKeys (+ useSeriesVisibility)" style={{ gridColumn: '1 / -1' }}>
          <ChartBoard>
            <MultiLineChart className="chart-board__chart" title="Demo board lines" height={220} winner="run a" hidden={board.hidden} hot={board.hot} onHot={board.setHot} best={{ hit: 'run a', mrr: 'run b' }}
              groups={DEMO_AXES.map((a) => ({ key: a.key, label: a.label, min: a.min }))} series={DEMO_SERIES.map((s) => ({ id: s.id, style: s.style, values: s.values }))} />
            <LegendPanel label="Demo panel" legendLabel="Runs (tick to show or hide)" fill modes={[{ id: 'top', label: 'Top scorer' }, { id: 'balanced', label: 'Balanced' }]} modesLabel="Win type" mode={mode} onMode={setMode}
              note="run a: highest overall, 82% over 3 metrics" items={DEMO_SERIES.map((s) => ({ id: s.id, label: s.label, style: s.style, value: `${Math.round(s.values.reduce((a, b) => a + b, 0) / s.values.length * 100)}%` }))}
              hidden={board.hidden} onToggle={board.toggle} onAll={() => board.showAll()} onNone={() => board.hideAll(DEMO_SERIES.map((x) => x.id))} onHot={board.setHot}>
              <LegendKeys onToggleMin={() => undefined} />
            </LegendPanel>
          </ChartBoard>
        </Tile>
        <Tile title="LineChart, BarChart, StackedBar">
          <LineChart title="Demo line" labels={['Mon', 'Tue', 'Wed']} series={[{ id: 'a', label: 'Questions', values: [4, 9, 6], tone: 1 }]} height={140} />
          <BarChart title="Demo bars" data={[{ label: 'Docs', value: 12, tone: 2 }, { label: 'Web', value: 7, tone: 3 }]} height={140} />
          <StackedBar title="Demo stack" labels={['Mon', 'Tue']} series={[{ id: 'ok', label: 'Ok', values: [5, 6], tone: 1 }, { id: 'bad', label: 'Failed', values: [1, 2], tone: 4 }]} height={140} />
        </Tile>
        <Tile title="Ring, Sparkline, StageStrip">
          <Ring title="Demo ring" segments={[{ label: 'Indexed', value: 8, tone: 1 }, { label: 'Stale', value: 2, tone: 3 }]} centerValue="10" centerLabel="documents" size={120} />
          <Sparkline ariaLabel="Demo sparkline" values={[3, 5, 4, 8, 6]} />
          <StageStrip title="Demo stages" stages={[{ id: 'load', label: 'Loading', status: 'done', detail: '3 of 3 files' }, { id: 'chunk', label: 'Chunking', status: 'running' }, { id: 'embed', label: 'Embedding', status: 'waiting' }]} />
        </Tile>
        <Tile title="TrendChart and PairedBars">
          <TrendChart title="Demo trend" target={0.8} best={2} points={[{ run_id: '1', label: 'run 1', value: 0.7 }, { run_id: '2', label: 'run 2', value: null }, { run_id: '3', label: 'run 3', value: 0.88 }]} />
          <PairedBars title="Demo pairs" nameA="run a" nameB="run b" items={[{ label: 'Hit', a: 0.9, b: 0.7 }, { label: 'MRR', a: 0.6, b: null }]} />
        </Tile>
      </TileGrid>
    </div>
  )
}
