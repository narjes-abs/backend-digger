import { MIN_RADAR_AXES, metricChartKind } from '../../../../design-system'
import type { MetricChartKind } from '../../../../design-system'
import { metricInfo, metricLabel } from './eval-logic'
import { MAX_RUNS, MIN_RUNS, pickWinner, runName, testsetOf } from './multi-compare'
import type { WinMode } from './multi-compare'
import { phaseGroups } from './phases'
import type { CompareManyResult, ManyRun } from './eval-types'

/**
 * Pure comparison rules (owner-approved spec). No React, no backend.
 *
 * - M_r: metrics of run r with a real value (null is never 0), higher-is-better 0-1 only.
 * - S: the shared pool = intersection of every run's M_r. Axes A: any metrics chosen from S (phases may be mixed).
 * - overall(r, A) = mean over A, equal weights; only comparable inside the same A, so it is always labelled "Overall over N metrics".
 * - Chart by n = |A|: 0-1 a table of each run's own values (a chart of one metric says nothing), 2 line chart, 3+ radar.
 */

export type ChartKind = MetricChartKind
/** How the axes were found: chosen by the user, one box per phase, one Mixed box over all of S, S itself when it has under 3 metrics, or nothing shared. */
export type Ladder = 'chosen' | 'phase' | 'mixed' | 'small' | 'empty'

export const MIN_QUESTIONS = 10
export const RADAR_MIN = MIN_RADAR_AXES

/** Chart for n axes: under 2 a table, 2 a line chart, 3 or more a radar. */
export const chartFor = (n: number): ChartKind => metricChartKind(n)
export const overallLabel = (n: number): string => `Overall over ${n} metric${n === 1 ? '' : 's'}`
export const winnerLabel = (n: number): string => `Winner on ${n} metric${n === 1 ? '' : 's'}`

const isReal = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** Metrics a run can contribute to axes and overall: real value, 0-1, higher is better. */
export function usableMetrics(r: Pick<ManyRun, 'metrics'>): string[] {
  return Object.entries(r.metrics).filter(([m, v]) => isReal(v) && v >= 0 && v <= 1 && !metricInfo(m)?.lower).map(([m]) => m)
}
/** Lower-is-better metrics with a real value (e.g. avg_calls): shown as a separate number, never in axes or overall. */
export function separateMetrics(r: Pick<ManyRun, 'metrics'>): Array<{ metric: string; value: number }> {
  return Object.entries(r.metrics).filter(([m, v]) => isReal(v) && metricInfo(m)?.lower).map(([metric, v]) => ({ metric, value: v as number }))
}

const intersect = (sets: string[][]): string[] => (sets.length ? sets[0].filter((m) => sets.every((s) => s.includes(m))) : [])

/** The shared pool S of the runs, in the first run's metric order. */
export const sharedPool = (runs: Array<Pick<ManyRun, 'metrics'>>): string[] => intersect(runs.map(usableMetrics))

/** overall(r, A): equal-weight mean of r's values over A; null when A is empty or a value is missing. */
export function overallOver(r: Pick<ManyRun, 'metrics'>, axes: string[]): number | null {
  if (!axes.length) return null
  const vals = axes.map((m) => r.metrics[m])
  if (!vals.every(isReal)) return null
  return (vals as number[]).reduce((a, b) => a + b, 0) / vals.length
}
/** Metrics of A below their "problem below" level. */
export const badOver = (r: Pick<ManyRun, 'metrics'>, axes: string[]): string[] => axes.filter((m) => { const bad = metricInfo(m)?.bad; const v = r.metrics[m]; return bad !== undefined && isReal(v) && v < bad })

export interface RankedRun { run: ManyRun; overall: number | null; bad: string[]; min: number | null; passes: boolean }
/** Runs best first: overall, then fewer bad metrics, then higher minimum metric, then lower cost per question. */
export function rankRuns(runs: ManyRun[], axes: string[]): RankedRun[] {
  const rows = runs.map((run): RankedRun => {
    const vals = axes.map((m) => run.metrics[m]).filter(isReal)
    const bad = badOver(run, axes)
    return { run, overall: overallOver(run, axes), bad, min: vals.length ? Math.min(...vals) : null, passes: bad.length === 0 }
  })
  const eq = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) < 1e-9)
  const cmp = (a: RankedRun, b: RankedRun): number => {
    if (!eq(a.overall, b.overall)) return (b.overall ?? -1) - (a.overall ?? -1)
    if (a.bad.length !== b.bad.length) return a.bad.length - b.bad.length
    if (!eq(a.min, b.min)) return (b.min ?? -1) - (a.min ?? -1)
    return (a.run.cost_per_question ?? Infinity) - (b.run.cost_per_question ?? Infinity)
  }
  return rows.sort(cmp)
}

export interface PhasePlan { id: string; label: string; axes: string[]; ladder: Ladder; chart: ChartKind }

/**
 * Boxes for the shared pool S. Each phase of S is a box with the chart for its own metric count (3+ radar, 2 line chart, 1 a compact table).
 * When no phase reaches 3 metrics but S itself does, the short phases merge into one "Mixed" radar over all of S.
 * When S has under 3 metrics there is one box over S (2 line chart, 1 table).
 */
export function planPhases(shared: string[]): PhasePlan[] {
  if (shared.length < RADAR_MIN) return shared.length ? [{ id: 'shared', label: 'Shared metrics', axes: shared, ladder: 'small', chart: chartFor(shared.length) }] : []
  const phases = phaseGroups({ shared_metrics: shared })
  if (shared.length >= RADAR_MIN && !phases.some((p) => p.metrics.length >= RADAR_MIN)) return [{ id: 'mixed', label: 'Mixed', axes: shared, ladder: 'mixed', chart: 'radar' }]
  return phases.map((p): PhasePlan => ({ id: p.id, label: p.label, axes: p.metrics, ladder: 'phase', chart: chartFor(p.metrics.length) }))
}

/** Boxes of a radar outcome: the phase plan, or one box over the metrics chosen by hand. */
export const boxesOf = (o: Pick<CompareOutcome, 'axes' | 'phases'>): PhasePlan[] =>
  o.phases.length ? o.phases : [{ id: 'chosen', label: 'Chosen metrics', axes: o.axes, ladder: 'chosen', chart: chartFor(o.axes.length) }]

export interface DropSuggestion { runId: string; runName: string; gain: number; missing: string[]; text: string }
/** When S has under 3 metrics: the run whose removal grows S the most. Null when no run helps or only 2 runs remain. */
export function suggestDrop(runs: ManyRun[]): DropSuggestion | null {
  if (runs.length <= MIN_RUNS) return null
  const base = sharedPool(runs).length
  let best: { r: ManyRun; pool: string[] } | null = null
  for (const r of runs) {
    const pool = sharedPool(runs.filter((x) => x.run_id !== r.run_id))
    if (pool.length > base && (!best || pool.length > best.pool.length)) best = { r, pool }
  }
  if (!best) return null
  const have = usableMetrics(best.r)
  const missing = best.pool.filter((m) => !have.includes(m))
  const gain = best.pool.length - base
  const name = runName(best.r)
  return { runId: best.r.run_id, runName: name, gain, missing, text: `Compare without ${name} (+${gain} metric${gain === 1 ? '' : 's'})` }
}

export interface Dropped { metric: string; missingIn: string[] }
export interface CompareWarning { kind: 'testset_differs' | 'judge_differs' | 'too_few_questions'; text: string }

export interface CompareOutcome {
  /** null = ok; otherwise why nothing is compared */
  refusal: string | null
  shared: string[]
  axes: string[]
  chart: ChartKind
  ladder: Ladder
  /** per-phase axes (only when axes were not chosen by hand) */
  phases: PhasePlan[]
  /** best first */
  ranked: RankedRun[]
  winner: ManyRun | null
  /** best overall when no run passes the bad thresholds ("none passes") */
  best: ManyRun | null
  nonePasses: boolean
  overallLabel: string
  winnerLabel: string
  /** metrics some runs have and others lack, dropped for everyone */
  dropped: Dropped[]
  suggestion: DropSuggestion | null
  /** run -> why it cannot be compared ("missing X, Y") */
  notComparable: Record<string, string>
  /** lower-is-better numbers per run, outside overall */
  separate: Record<string, Array<{ metric: string; value: number }>>
  /** each run's own metrics (shown when there is no shared metric) */
  own: Record<string, string[]>
  warnings: CompareWarning[]
  notes: string[]
}

/** Run the rules. `chosen` = axes picked by hand (filtered to S); omitted = all of S. */
export function evaluateCompare(runs: ManyRun[], chosen?: string[]): CompareOutcome {
  const empty: CompareOutcome = {
    refusal: null, shared: [], axes: [], chart: 'table', ladder: 'empty', phases: [], ranked: [], winner: null, best: null, nonePasses: false,
    overallLabel: overallLabel(0), winnerLabel: winnerLabel(0), dropped: [], suggestion: null, notComparable: {}, separate: {}, own: {}, warnings: [], notes: [],
  }
  if (runs.length < MIN_RUNS) return { ...empty, refusal: 'Pick at least two runs to compare.' }
  if (runs.length > MAX_RUNS) return { ...empty, refusal: `At most ${MAX_RUNS} runs can be compared at once.` }

  const usable = runs.map(usableMetrics)
  const shared = sharedPool(runs)
  const union = [...new Set(usable.flat())]
  const dropped = union.filter((m) => !shared.includes(m)).map((m) => ({ metric: m, missingIn: runs.filter((_, i) => !usable[i].includes(m)).map(runName) }))
  const axes = chosen ? shared.filter((m) => chosen.includes(m)) : shared
  const n = axes.length
  const chart = chartFor(n)

  const suggestion = shared.length < RADAR_MIN ? suggestDrop(runs) : null
  const notComparable: Record<string, string> = {}
  if (suggestion) notComparable[suggestion.runId] = `not comparable: missing ${suggestion.missing.map(metricLabel).join(', ')}`

  const ranked = rankRuns(runs, axes)
  const passing = n > 0 ? ranked.filter((x) => x.passes) : []
  const winner = passing[0]?.run ?? null
  const nonePasses = n > 0 && !winner
  const phases = chosen ? [] : planPhases(shared)
  const ladder: Ladder = n === 0 ? 'empty' : chosen ? 'chosen' : n < RADAR_MIN ? 'small' : phases[0].ladder

  const warnings: CompareWarning[] = []
  const sets = [...new Set(runs.map(testsetOf))]
  if (sets.length > 1) warnings.push({ kind: 'testset_differs', text: `Different test sets (${sets.join('; ')}). Compared on the questions they share.` })
  const judges = [...new Set(runs.map((r) => r.judge_model ?? 'none'))]
  if (judges.length > 1) warnings.push({ kind: 'judge_differs', text: `Different judge models (${judges.join(', ')}). Scores may not be comparable; shown anyway.` })
  const few = runs.filter((r) => r.questions < MIN_QUESTIONS)
  if (few.length) warnings.push({ kind: 'too_few_questions', text: `Fewer than ${MIN_QUESTIONS} questions answered in ${few.map(runName).join(', ')}. Treat the scores as rough.` })

  const notes: string[] = dropped.map((d) => `${metricLabel(d.metric)} left out for every run: no value in ${d.missingIn.join(', ')}.`)
  if (n > 0 && nonePasses) notes.push('No run passes the minimum levels: the best overall is shown as "none passes".')

  return {
    refusal: null, shared, axes, chart, ladder, phases, ranked, winner, best: nonePasses ? ranked[0]?.run ?? null : winner, nonePasses,
    overallLabel: overallLabel(n), winnerLabel: winnerLabel(n), dropped, suggestion, notComparable,
    separate: Object.fromEntries(runs.map((r) => [r.run_id, separateMetrics(r)])),
    own: Object.fromEntries(runs.map((r, i) => [r.run_id, usable[i]])),
    warnings, notes,
  }
}

/** Winner among the runs that pass over `axes`. "top" = best overall (tie-breaks in `rankRuns`); "balanced" = best weakest node. */
export function winnerIn(runs: ManyRun[], axes: string[], mode: WinMode = 'top'): string | null {
  if (!axes.length) return null
  if (mode === 'top') return rankRuns(runs, axes).find((x) => x.passes)?.run.run_id ?? null
  return resultFor({ runs, warnings: [] }, axes, 'balanced').winner
}

/**
 * The runs scored over `axes` in the shape the charts take: overall = mean of the axes, bad metrics and the pass gate over the axes, best run per metric,
 * winner by `winnerIn`. Metrics outside the axes stay on each run; the backend's own overall, gate and shared list are not used.
 */
export function resultFor(base: Pick<CompareManyResult, 'runs' | 'warnings'>, axes: string[], mode: WinMode = 'top'): CompareManyResult {
  const runs = base.runs.map((r) => { const bad = badOver(r, axes); return { ...r, overall: overallOver(r, axes), bad_metrics: bad, passes: bad.length === 0 } })
  const best = Object.fromEntries(axes.flatMap((m) => {
    const top = runs.filter((r) => isReal(r.metrics[m])).sort((a, b) => (b.metrics[m] as number) - (a.metrics[m] as number))[0]
    return top ? [[m, top.run_id]] : []
  }))
  const res: CompareManyResult = { runs, shared_metrics: axes, best_by_metric: best, winner: null, warnings: base.warnings }
  return { ...res, winner: mode === 'top' ? winnerIn(runs, axes, 'top') : pickWinner(res, 'balanced') }
}
