import type { ReactNode } from 'react'
import type { CompareManyResult, ManyRun } from './eval-types'
import { formatRatio } from '../../../../api/format'
import type { WinMode } from './compare-engine'
import { ChartBoard, LegendKeys, LegendPanel, MultiLineChart, seriesStyle, useSeriesVisibility } from '../../../../design-system'
import { useWinMode } from './useWinMode'
import { winnerIn, winnerNote } from './compare-engine'
import { runColorIndex, runJudge, bestByGroup, chartGroups, hoverCard, lineSeries, runMetricsText, runName, minAcceptable } from './multi-compare'

const MIN_ID = '__min__'
const WIN_MODES = [{ id: 'top', label: 'Top scorer' }, { id: 'balanced', label: 'Balanced' }]

/**
 * The standard comparison chart: `MultiLineChart` (x = metrics with Overall first, one line per run, y = 0-100%) next to the shared side panel
 * (win type, why the winner won, legend entries that hide or show a line, keys). The legend entries are display only, nothing is recalculated;
 * the chart grows with the run count. With `hoverCard`, a column card lists every run high to low with the gap to the best.
 */
export function RunLines({ res, runs, title, height = Math.min(460, 316 + runs.length * 14), hoverCard: withCard = true, mode: modeProp, onMode }: { res: CompareManyResult; runs: ManyRun[]; title: string; height?: number; hoverCard?: boolean; mode?: WinMode; onMode?: (m: WinMode) => void }) {
  const { hidden, hot, setHot, toggle, showAll, hideAll } = useSeriesVisibility()
  const [mode, setMode] = useWinMode(modeProp, onMode)
  const winner = winnerIn(res.runs, res.shared_metrics, mode)
  const groups = chartGroups(res, runs)
  const order = sideOrder(runs, winner)
  const series = lineSeries(res, runs).map((s) => ({ ...s, style: seriesStyle(runColorIndex(res, s.id)) }))
  return (
    <ChartBoard>
      <MultiLineChart className="chart-board__chart" title={title} height={height} winner={winner} hidden={hidden} hot={hot} onHot={setHot} showMin={!hidden.has(MIN_ID)}
        groups={groups.map((g) => ({ key: g.key, label: g.label, min: minAcceptable(g.key, res.shared_metrics) }))} series={series} best={bestByGroup(res, runs)}
        summary={runs.map((r) => runMetricsText(r, res.shared_metrics))}
        card={withCard ? (gi) => {
          const rows = hoverCard(res, runs, groups[gi].key).filter((row) => !hidden.has(row.id))
          const min = minAcceptable(groups[gi].key, res.shared_metrics)
          return {
            title: groups[gi].label, footer: min !== null ? `minimum ${formatRatio(min)}` : undefined,
            rows: rows.map((row) => ({ id: row.id, style: seriesStyle(runColorIndex(res, row.id)), label: row.id === winner ? '🏆' : '', tag: row.isBest ? <span className="dc-tag dc-tag--ok">best</span> : undefined, value: formatRatio(row.value), note: row.deltaToBest ? `${row.deltaToBest > 0 ? '+' : ''}${row.deltaToBest} pts` : '' })),
          }
        } : undefined} />
      <RunSide res={res} runs={runs} order={order} hidden={hidden} winner={winner} mode={mode} height={height} fill label="Lines (press to hide or show)"
        onMode={setMode} onToggle={toggle} onAll={() => showAll(runs.map((r) => r.run_id))} onNone={() => hideAll(runs.map((r) => r.run_id))} onHot={setHot}
        value={(r) => formatRatio(r.overall)}>
        <LegendKeys winnerLabel="winner run (glowing line)" showMin={!hidden.has(MIN_ID)} onToggleMin={() => toggle(MIN_ID)} />
      </RunSide>
    </ChartBoard>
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
/** The right-hand section shared by the line and radar charts (a `LegendPanel`): win type, why the winner won, show/hide checkboxes with All / None, runs sorted winner first. */
export function RunSide({ res, runs, order, hidden, winner, mode, height, label, note, onMode, onToggle, onAll, onNone, onHot, value, children, fill }: RunSideProps) {
  const items = order.map((i) => { const r = runs[i]; return { id: r.run_id, label: `${r.run_id === winner ? '🏆 ' : ''}${runName(r)}`, sub: runJudge(r), style: seriesStyle(runColorIndex(res, r.run_id)), value: value?.(r), title: runMetricsText(r, res.shared_metrics) } })
  return (
    <LegendPanel label={label} legendLabel="Runs (tick to show or hide)" modes={WIN_MODES} modesLabel="Win type" mode={mode} onMode={(m) => onMode(m as WinMode)} height={height} fill={fill}
      note={note ?? (winner ? `${runName(runs.find((r) => r.run_id === winner)!)}: ${winnerNote(res, mode, winner)}` : 'No winner: no run is above the minimum on every metric.')}
      items={items} hidden={hidden} onToggle={onToggle} onAll={onAll} onNone={onNone} onHot={onHot} dense={runs.length > 6}>
      {children}
    </LegendPanel>
  )
}

/** Side-panel order: the winner first, then overall high to low. Returns indexes into `runs`. */
export const sideOrder = (runs: ManyRun[], winner: string | null): number[] =>
  runs.map((_, i) => i).sort((a, b) => Number(runs[b].run_id === winner) - Number(runs[a].run_id === winner) || (runs[b].overall ?? -1) - (runs[a].overall ?? -1))
