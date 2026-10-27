import { useState } from 'react'
import { AdvancedFold, Callout, ChartLegend, CompactRow, DeleteConfirm, DeleteLink, Fold, HoverCard, Legend, MetricRow, MetricTile, MultiLineChart, PairedBars, Radar, TrendChart, seriesStyle, InfoIcon, NumberField, ScrollList, Tile, TileGrid, tileAt, useShown } from '../../design-system'

const SWATCHES = ['--ground', '--surface', '--surface-glass', '--surface-raised', '--accent', '--ok', '--warn', '--bad', '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6']
const ROWS = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Row ${i + 1}` }))

const DEMO_AXES = [{ key: 'hit', label: 'Hit', min: 0.6, best: 'run a' }, { key: 'mrr', label: 'MRR', min: 0.6, best: 'run b' }, { key: 'recall', label: 'Recall', min: 0.6, best: 'run a' }]
const DEMO_SERIES = [
  { id: 'run a', label: 'run a', style: seriesStyle(0), values: [0.92, 0.7, 0.85] },
  { id: 'run b', label: 'run b', style: seriesStyle(1), values: [0.78, 0.81, 0.7] },
]

/** Live catalogue of the design system (route /dev/design-system). Each block is the shared component, not a copy. */
export function DesignSystemPage() {
  const [num, setNum] = useState<number>(5)
  const [armed, setArmed] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const list = useShown(ROWS.length, 10)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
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

      <h2 className="dc-section">Tokens</h2>
      <div className="dc-row">
        {SWATCHES.map((t) => (
          <span key={t} className="dc-tag" style={{ borderColor: 'var(--edge-strong)' }}>
            <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 3, background: `var(${t})`, marginRight: 6, border: '1px solid var(--edge-strong)' }} />{t}
          </span>
        ))}
      </div>

      <h2 className="dc-section">TileGrid, Tile (spans mode)</h2>
      <TileGrid mode="spans">
        <Tile title="Wide tile" style={tileAt(1, 8)}>8 of 12 columns from 880 px.</Tile>
        <Tile title="Side tile" style={tileAt(9, 4)}>4 of 12 columns.</Tile>
        <Tile title="Full width">Default: full width.</Tile>
      </TileGrid>

      <h2 className="dc-section">MetricRow, MetricTile, Fold, Legend</h2>
      <div className="dc-stack">
        <MetricRow>
          <MetricTile label="Chunks" value={1240} />
          <MetricTile label="Stale share" value="12%" hint="indexed more than 7 days ago" tone="warn" />
          <MetricTile label="Failing" value={0} tone="ok" />
        </MetricRow>
        <Fold title="Fold (muted title)">Content that stays reachable but folded.</Fold>
        <Fold strong title="Fold (strong title)">Same, for a fold inside a card.</Fold>
        <Legend label="Legend" items={[{ label: 'docs', tone: 1, count: 12 }, { label: 'stale, greyed', swatch: 'faint' }, { label: 'near-duplicate, circled', swatch: 'ring' }]} />
      </div>

      <h2 className="dc-section">Callout</h2>
      <div className="dc-stack">
        <Callout icon="&#128274;" actions={<button type="button" className="dc-btn dc-btn--sm">Action</button>}>Warn (default): attention note with a coloured left bar.</Callout>
        <Callout tone="ok">Ok tone.</Callout>
        <Callout tone="bad" role="alert">Bad tone, blocking problem.</Callout>
        <Callout tone="info" compact>Info, compact.</Callout>
      </div>

      <h2 className="dc-section">Fields: NumberField, InfoIcon, CompactRow, AdvancedFold</h2>
      <Tile>
        <CompactRow>
          <label className="dc-field">Top K <InfoIcon text="Full help text sits behind the i icon." /><NumberField value={num} onChange={setNum} min={1} max={20} showRange /></label>
          <label className="dc-field">Threshold<NumberField value={0.5} onChange={() => {}} min={0} max={1} step={0.05} showRange /></label>
        </CompactRow>
        <AdvancedFold count={2}>
          <label className="dc-field">Extra A<NumberField value={1} onChange={() => {}} min={0} max={9} /></label>
          <label className="dc-field">Extra B<NumberField value={2} onChange={() => {}} min={0} max={9} /></label>
        </AdvancedFold>
      </Tile>

      <h2 className="dc-section">DeleteConfirm</h2>
      <Tile>
        <DeleteConfirm name="demo" noun="run" armed={armed} error={failed} onArm={() => { setFailed(null); setArmed(true) }} onCancel={() => setArmed(false)}
          onConfirm={() => { setArmed(false); setFailed('Delete failed (demo error line).') }} />
      </Tile>

      <h2 className="dc-section">DeleteLink</h2>
      <Tile>
        <DeleteLink name="demo" noun="run" onConfirm={() => undefined} />
      </Tile>

      <h2 className="dc-section">ChartLegend (+ seriesStyle)</h2>
      <Tile>
        <ChartLegend label="Demo series" items={legend} hidden={hidden} onToggle={toggle} onAll={() => setHidden(new Set())} onNone={() => setHidden(new Set(legend.map((l) => l.id)))} height={220} />
      </Tile>

      <h2 className="dc-section">HoverCard</h2>
      <Tile>
        <div style={{ position: 'relative', height: 120 }}>
          <HoverCard title="MRR" left={8} top={4} width={220} rows={legend.slice(0, 3).map((l, i) => ({ id: l.id, style: l.style, value: l.value, tag: i === 0 ? <span className="dc-tag dc-tag--ok">best</span> : undefined, note: i ? `-${i * 4} pts` : '' }))} footer="minimum 60%" />
        </div>
      </Tile>

      <h2 className="dc-section">Radar (a 2-metric phase adds Overall as the third axis)</h2>
      <Tile>
        <Radar title="Demo radar" axes={DEMO_AXES} series={DEMO_SERIES} winner="run a" />
      </Tile>

      <h2 className="dc-section">MultiLineChart</h2>
      <Tile>
        <MultiLineChart title="Demo lines" height={260} winner="run a" best={{ hit: 'run a', mrr: 'run b' }} groups={DEMO_AXES.map((a) => ({ key: a.key, label: a.label, min: a.min }))} series={DEMO_SERIES.map((s) => ({ id: s.id, style: s.style, values: s.values }))}
          card={(gi) => ({ title: DEMO_AXES[gi].label, rows: DEMO_SERIES.map((s) => ({ id: s.id, style: s.style, value: `${Math.round((s.values[gi] ?? 0) * 100)}%` })), footer: 'minimum 60%' })} />
      </Tile>

      <h2 className="dc-section">TrendChart and PairedBars</h2>
      <Tile>
        <TrendChart title="Demo trend" target={0.8} best={2} points={[{ run_id: '1', label: 'run 1', value: 0.7 }, { run_id: '2', label: 'run 2', value: null }, { run_id: '3', label: 'run 3', value: 0.88 }]} />
        <PairedBars title="Demo pairs" nameA="run a" nameB="run b" items={[{ label: 'Hit', a: 0.9, b: 0.7 }, { label: 'MRR', a: 0.6, b: null }]} />
      </Tile>

      <h2 className="dc-section">ScrollList + useShown</h2>
      <ScrollList label="Demo rows" height={220} moreCount={list.moreCount} onMore={list.more}>
        <table className="dc-table"><thead><tr><th>#</th><th>Name</th></tr></thead>
          <tbody>{ROWS.slice(0, list.shown).map((r) => <tr key={r.id}><td>{r.id}</td><td>{r.name}</td></tr>)}</tbody></table>
      </ScrollList>
    </div>
  )
}
