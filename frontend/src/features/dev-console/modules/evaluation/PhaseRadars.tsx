import { useMemo } from 'react'
import { formatRatio } from '../../../../api/format'
import { metricInfo, metricLabel } from './metric-catalog'
import type { CompareManyResult as Res } from './eval-types'
import { RunSide, sideOrder } from './EvalCharts'
import { useWinMode } from './useWinMode'
import { ChartBoard, MetricChart, MetricChartGrid, ValuesTable as DsValuesTable, seriesStyle, useSeriesVisibility } from '../../../../design-system'
import type { MetricAxis } from '../../../../design-system'
import { winnerIn, resultFor } from './compare-engine'
import type { PhasePlan } from './compare-rules'
import { bestByGroup, minAcceptable, runName } from './multi-compare'
import type { WinMode } from './compare-engine'

/** Axes of a chart over `metrics`: label, minimum (metrics without a target use the chart's 60%), lower-is-better flag, best run. */
const axesOf = (metrics: string[], best: Record<string, string> = {}): MetricAxis[] =>
  metrics.map((m) => ({ key: m, label: metricLabel(m), min: minAcceptable(m, metrics), lower: !!metricInfo(m)?.lower, best: best[m] }))

/** Compact table of each run's own values on the given metrics (a phase with too few metrics for a chart, or runs that share nothing). Best value per column highlighted. */
export function ValuesTable({ runs, metrics, caption, highlight = true }: { runs: Res['runs']; metrics: string[]; caption?: string; highlight?: boolean }) {
  return <DsValuesTable rowLabel="Run" axes={axesOf(metrics)} caption={caption} highlight={highlight} format={formatRatio} series={runs.map((r) => ({ id: r.run_id, label: runName(r), values: metrics.map((m) => r.metrics[m]) }))} />
}

/** One box of the plan: the run result rescored over the box's own axes, drawn by `MetricChart` (radar 3+, lines 2, table 1). */
function Box({ plan, res, mode, hidden, hot }: { plan: PhasePlan; res: Res; mode: WinMode; hidden: Set<string>; hot: string | null }) {
  const sub = useMemo(() => resultFor(res, plan.axes, mode), [res, plan.axes, mode])
  const best = bestByGroup(sub, sub.runs)
  const title = `${plan.label}: ${plan.axes.length} metric${plan.axes.length === 1 ? '' : 's'} compared across ${sub.runs.length} runs`
  return (
    <MetricChart heading={plan.label} title={title} chipsLabel={`${plan.label} score per run`} rowLabel="Run" axes={axesOf(plan.axes, best)} winner={sub.winner} hidden={hidden} hot={hot} format={formatRatio}
      series={sub.runs.map((r) => ({ id: r.run_id, label: runName(r), style: seriesStyle(res.runs.findIndex((x) => x.run_id === r.run_id)), values: plan.axes.map((m) => r.metrics[m] ?? null), total: r.overall }))} />
  )
}

/**
 * Winner per box: one box per plan (radar, line chart or compact table by metric count, see `planPhases`), all sharing one right section
 * (win type, show/hide runs). `res` is the result scored over every axis (`resultFor`); each box is rescored over its own axes.
 */
export function PhaseRadars({ res, plans, mode: modeProp, onMode }: { res: Res; plans: PhasePlan[]; mode?: WinMode; onMode?: (m: WinMode) => void }) {
  const { hidden, hot, setHot, toggle, showAll, hideAll } = useSeriesVisibility()
  const [mode, setMode] = useWinMode(modeProp, onMode)
  const wins = plans.map((p) => winnerIn(res.runs, p.axes, mode))
  const note = plans.map((p, k) => `${p.label}: ${wins[k] ? runName(res.runs.find((r) => r.run_id === wins[k])!) : 'no winner'}`).join(' · ')
  return (
    <ChartBoard>
      <MetricChartGrid>
        {plans.map((p) => <Box key={p.id} plan={p} res={res} mode={mode} hidden={hidden} hot={hot} />)}
      </MetricChartGrid>
      <RunSide res={res} runs={res.runs} order={sideOrder(res.runs, null)} hidden={hidden} winner={null} mode={mode} height="auto" fill label="Runs (tick to show or hide)" note={note}
        onMode={setMode} onToggle={toggle} onAll={() => showAll()} onNone={() => hideAll(res.runs.map((r) => r.run_id))} onHot={setHot} />
    </ChartBoard>
  )
}
