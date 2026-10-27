import { useState } from 'react'
import type { ReactNode } from 'react'
import type { CompareManyResult, ManyRun } from './eval-types'
import type { WinMode } from './multi-compare'
import { ChartLegend, MultiLineChart, seriesStyle } from '../../../../design-system'
import { winnerIn } from './compare-rules'
import { runJudge, winnerNote, bestByGroup, chartGroups, hoverCard, lineSeries, pct, runMetricsText, runName, minAcceptable } from './multi-compare'

const MIN_ID = '__min__'

/**
 * The standard comparison chart: `MultiLineChart` (x = metrics with Overall first, one line per run, y = 0-100%) next to the shared side panel
 * (win type, why the winner won, legend entries that hide or show a line, keys). The legend entries are display only, nothing is recalculated;
 * the chart grows with the run count. With `hoverCard`, a column card lists every run high to low with the gap to the best.
 */
export function RunLines({ res, runs, title, height = Math.min(460, 316 + runs.length * 14), hoverCard: withCard = true, mode: modeProp, onMode }: { res: CompareManyResult; runs: ManyRun[]; title: string; height?: number; hoverCard?: boolean; mode?: WinMode; onMode?: (m: WinMode) => void }) {
  const [hot, setHot] = useState<string | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [modeState, setModeState] = useState<WinMode>('top')
  const mode = modeProp ?? modeState
  const setMode = (m: WinMode) => { setModeState(m); onMode?.(m) }
  const toggle = (id: string) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const winner = winnerIn(res.runs, res.shared_metrics, mode)
  const groups = chartGroups(res, runs)
  const order = sideOrder(runs, winner)
  const series = lineSeries(res, runs).map((s, i) => ({ ...s, style: seriesStyle(i) }))
  return (
    <div className="eval-lines-wrap">
      <MultiLineChart className="eval-lines-chart" title={title} height={height} winner={winner} hidden={hidden} hot={hot} onHot={setHot} showMin={!hidden.has(MIN_ID)}
        groups={groups.map((g) => ({ key: g.key, label: g.label, min: minAcceptable(g.key, res.shared_metrics) }))} series={series} best={bestByGroup(res, runs)}
        summary={runs.map((r) => runMetricsText(r, res.shared_metrics))}
        card={withCard ? (gi) => {
          const rows = hoverCard(res, runs, groups[gi].key).filter((row) => !hidden.has(row.id))
          const min = minAcceptable(groups[gi].key, res.shared_metrics)
          return {
            title: groups[gi].label, footer: min !== null ? `minimum ${pct(min)}` : undefined,
            rows: rows.map((row) => ({ id: row.id, style: seriesStyle(runs.findIndex((r) => r.run_id === row.id)), label: row.id === winner ? '🏆' : '', tag: row.isBest ? <span className="dc-tag dc-tag--ok">best</span> : undefined, value: pct(row.value), note: row.deltaToBest ? `${row.deltaToBest > 0 ? '+' : ''}${row.deltaToBest} pts` : '' })),
          }
        } : undefined} />
      <RunSide res={res} runs={runs} order={order} hidden={hidden} winner={winner} mode={mode} height={height} fill label="Lines (press to hide or show)"
        onMode={setMode} onToggle={toggle} onAll={() => setHidden((h) => { const n = new Set(h); runs.forEach((r) => n.delete(r.run_id)); return n })} onNone={() => setHidden((h) => new Set([...h, ...runs.map((r) => r.run_id)]))} onHot={setHot}
        value={(r) => pct(r.overall)}>
        <ul className="eval-side__keys">
          <li>
            <label className={`chart-legend__row${hidden.has(MIN_ID) ? ' is-off' : ''}`}><input type="checkbox" checked={!hidden.has(MIN_ID)} onChange={() => toggle(MIN_ID)} aria-label="Show minimum acceptable line" /><svg width="22" height="10" aria-hidden="true"><line className="chart__min" x1="1" x2="21" y1="5" y2="5" /></svg>minimum acceptable</label>
          </li>
          <li className="chart__key"><svg width="22" height="16" aria-hidden="true"><circle className="chart__best-glow" cx="11" cy="8" r="7" /><circle className="chart__best-ring" cx="11" cy="8" r="4.5" fill="none" strokeWidth="2" /></svg>best for this metric</li>
          <li className="chart__key"><svg width="22" height="10" aria-hidden="true"><line className="chart__halo chart__halo--key" x1="1" x2="21" y1="5" y2="5" strokeWidth="9" strokeLinecap="round" /><line className="chart__key-line" x1="1" x2="21" y1="5" y2="5" strokeWidth="3" strokeLinecap="round" /></svg>winner run (glowing line)</li>
        </ul>
      </RunSide>
    </div>
  )
}

export interface RunSideProps {
  res: CompareManyResult; runs: ManyRun[]; order: number[]; hidden: Set<string>; winner: string | null; mode: WinMode; height?: number | string; label: string
  onMode: (m: WinMode) => void; onToggle: (id: string) => void; onAll: () => void; onNone: () => void; onHot: (id: string | null) => void
  /** replaces the one-line "why the winner won" (a chart with several winners) */
  note?: ReactNode
  /** right-hand value of a run's row */
  value?: (r: ManyRun) => ReactNode
  /** extra rows pinned under the run list (keys) */
  children?: ReactNode
  /** stretch to the height of the neighbouring boxes: framed panel, run rows share the free height */
  fill?: boolean
}
/** The right-hand section shared by the line and radar charts: win type, why the winner won, show/hide checkboxes with All / None, runs sorted winner first. */
export function RunSide({ res, runs, order, hidden, winner, mode, height, label, note, onMode, onToggle, onAll, onNone, onHot, value, children, fill }: RunSideProps) {
  const items = order.map((i) => { const r = runs[i]; return { id: r.run_id, label: `${r.run_id === winner ? '🏆 ' : ''}${runName(r)}`, sub: runJudge(r), style: seriesStyle(i), value: value?.(r), title: runMetricsText(r, res.shared_metrics) } })
  return (
    <aside className={`eval-side${fill ? ' eval-side--fill' : ''}`} style={{ height }} aria-label={label}>
      <div className="dc-seg" role="group" aria-label="Win type">
        <button type="button" className="dc-seg__btn" aria-pressed={mode === 'top'} onClick={() => onMode('top')}>Top scorer</button>
        <button type="button" className="dc-seg__btn" aria-pressed={mode === 'balanced'} onClick={() => onMode('balanced')}>Balanced</button>
      </div>
      <p className="eval-note eval-side__why" role="status">{note ?? (winner ? `${runName(runs.find((r) => r.run_id === winner)!)}: ${winnerNote(res, mode, winner)}` : 'No winner: no run is above the minimum on every metric.')}</p>
      <ChartLegend label="Runs (tick to show or hide)" items={items} hidden={hidden} onToggle={onToggle} onAll={onAll} onNone={onNone} onHover={onHot} dense={runs.length > 6} />
      {children}
    </aside>
  )
}

/** Side-panel order: the winner first, then overall high to low. Returns indexes into `runs`. */
export const sideOrder = (runs: ManyRun[], winner: string | null): number[] =>
  runs.map((_, i) => i).sort((a, b) => Number(runs[b].run_id === winner) - Number(runs[a].run_id === winner) || (runs[b].overall ?? -1) - (runs[a].overall ?? -1))
