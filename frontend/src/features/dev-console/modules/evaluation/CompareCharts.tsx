import { useMemo } from 'react'
import { RunLines } from './EvalCharts'
import { PhaseRadars, ValuesTable } from './PhaseRadars'
import { chartFor } from './compare-rules'
import type { CompareOutcome, PhasePlan } from './compare-rules'
import { sortRuns } from './multi-compare'
import type { WinMode } from './multi-compare'
import type { CompareManyResult } from './eval-types'

/** Boxes of a radar outcome: the phase plan, or one box over the metrics chosen by hand. */
export const boxesOf = (o: Pick<CompareOutcome, 'axes' | 'phases'>): PhasePlan[] =>
  o.phases.length ? o.phases : [{ id: 'chosen', label: 'Chosen metrics', axes: o.axes, ladder: 'chosen', chart: chartFor(o.axes.length) }]

/**
 * The one chart of a comparison, chosen by the rules (`compare-rules`): under 2 metrics a table of each run's own values, 2 a line chart over Overall and the
 * metrics, 3 or more one box per phase (radar, line chart or compact table by the box's own metric count). `res` is the result from `resultFor` over `o.axes`.
 */
export function CompareCharts({ res, o, mode, onMode, title }: { res: CompareManyResult; o: CompareOutcome; mode?: WinMode; onMode?: (m: WinMode) => void; title: string }) {
  const sorted = useMemo(() => sortRuns(res), [res])
  if (o.chart === 'table') return <ValuesTable runs={sorted} metrics={o.axes.length ? o.axes : [...new Set(Object.values(o.own).flat())]} highlight={o.axes.length > 0} />
  if (o.chart === 'line') return <RunLines res={res} runs={sorted} mode={mode} onMode={onMode} hoverCard={false} title={title} />
  return <PhaseRadars res={res} plans={boxesOf(o)} mode={mode} onMode={onMode} />
}
