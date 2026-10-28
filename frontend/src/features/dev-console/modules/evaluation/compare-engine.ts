import { formatRatio } from '../../../../api/format'
import { formatScore } from '../../../../api/format'
import { GROUPS, metricLabel, metricInfo, problemLevel } from './metric-catalog'
import type { CompareFlip, CompareManyResult, CompareMetric, ManyRun } from './eval-types'

/**
 * The compare engine: gate (bad metrics), rank, winner, win stats and the compare and flip text. Pure, no React, no backend.
 * Depends on the metric catalog only; the run-list helpers and the chart planning sit above it.
 */

// ---------- pair compare text ----------

const EPS = 0.005
export type Direction = 'good' | 'bad' | 'tie'

/** Colour direction of a delta (b minus a): every quality metric is higher-is-better; cost and time are lower-is-better. */
export function deltaDirection(delta: number | null | undefined, lowerIsBetter = false): Direction {
  if (delta === null || delta === undefined || Math.abs(delta) < EPS) return 'tie'
  return (delta > 0) !== lowerIsBetter ? 'good' : 'bad'
}

/** "+0.12", "-0.05", "0.00", "–". */
export function formatMetricDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined || Number.isNaN(delta)) return '–'
  if (Math.abs(delta) < EPS) return '0.00'
  return `${delta > 0 ? '+' : '-'}${formatScore(Math.abs(delta))}`
}

/** Delta computed from the two values (null when either is missing). */
export function deltaOf(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : b - a
}

export type Winner = 'a' | 'b' | 'tie'
export function winnerOf(m: Pick<CompareMetric, 'a' | 'b' | 'delta' | 'better'>): Winner | null {
  if (m.better) return m.better
  const d = m.delta ?? deltaOf(m.a, m.b)
  if (d === null) return null
  return Math.abs(d) < EPS ? 'tie' : d > 0 ? 'b' : 'a'
}
/** "hybrid wins", "tie" or "not comparable" for the A/B pair table. */
export function pairWinnerLabel(w: Winner | null, a: string, b: string): string {
  return w === 'a' ? `${a} wins` : w === 'b' ? `${b} wins` : w === 'tie' ? 'tie' : 'not comparable'
}

/** Metrics by group in group order (unknown groups last). */
export function groupCompare(metrics: CompareMetric[]): Array<{ group: string; metrics: CompareMetric[] }> {
  const order = GROUPS.map((g) => g.id as string)
  const groups = [...new Set(metrics.map((m) => m.group))].sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99))
  return groups.map((group) => ({ group, metrics: metrics.filter((m) => m.group === group) }))
}

/** Backend verdict when given, otherwise a count of wins. */
export function verdictLine(metrics: CompareMetric[], labelA: string, labelB: string, backend?: string | null): string {
  if (backend && backend.trim()) return backend.trim()
  const wins = { a: 0, b: 0, tie: 0 }
  for (const m of metrics) { const w = winnerOf(m); if (w) wins[w] += 1 }
  if (wins.a + wins.b + wins.tie === 0) return 'No metric could be compared.'
  if (wins.a === wins.b) return `${labelA} and ${labelB} are level: ${wins.a} wins each, ${wins.tie} tied.`
  const [best, n, other] = wins.a > wins.b ? [labelA, wins.a, wins.b] : [labelB, wins.b, wins.a]
  return `${best} is better on ${n} of ${n + other + wins.tie} metrics.`
}

export interface FlipText { id: string; metric: string; text: string; direction: Direction }
/** "faithfulness: 0.60 → 0.90 (improved)"; direction says whether B improved on A. */
export function formatFlipped(f: CompareFlip, questions?: Record<string, string>): FlipText {
  const d = deltaOf(f.a, f.b)
  const direction = deltaDirection(d)
  const word = d === null ? 'not comparable' : direction === 'good' ? 'improved' : direction === 'bad' ? 'got worse' : 'unchanged'
  return {
    id: f.question_id, metric: f.metric, direction,
    text: `${questions?.[f.question_id] ?? f.question_id} - ${metricLabel(f.metric)}: ${formatScore(f.a)} → ${formatScore(f.b)} (${word})`,
  }
}

// ---------- gate, rank and winner over many runs ----------

export const isReal = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** overall(r, A): equal-weight mean of r's values over A; null when A is empty or a value is missing. */
export function overallOver(r: Pick<ManyRun, 'metrics'>, axes: string[]): number | null {
  if (!axes.length) return null
  const vals = axes.map((m) => r.metrics[m])
  if (!vals.every(isReal)) return null
  return (vals as number[]).reduce((a, b) => a + b, 0) / vals.length
}
/** Metrics of A below their "problem below" level. */
export const badOver = (r: Pick<ManyRun, 'metrics'>, axes: string[]): string[] => axes.filter((m) => { const bad = problemLevel(m); const v = r.metrics[m]; return bad !== undefined && isReal(v) && v < bad })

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

export type WinMode = 'top' | 'balanced'
const nodeOf = (m: string): string => metricInfo(m)?.group ?? 'other'
const meanOf = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
/** Per run: metrics it wins among the runs that pass the gate, and its weakest node (lowest node mean over the shared metrics). */
function winStats(res: CompareManyResult, gated: ManyRun[]) {
  const wins = new Map<string, number>(gated.map((r) => [r.run_id, 0]))
  for (const m of res.shared_metrics) {
    const vals = gated.map((r) => r.metrics[m]).filter((v): v is number => typeof v === 'number')
    if (!vals.length) continue
    const top = Math.max(...vals)
    gated.filter((r) => r.metrics[m] === top).forEach((r) => wins.set(r.run_id, (wins.get(r.run_id) ?? 0) + 1))
  }
  const nodes = Array.from(new Set(res.shared_metrics.map(nodeOf)))
  const weakest = (r: ManyRun) => Math.min(...nodes.map((k) => meanOf(res.shared_metrics.filter((m) => nodeOf(m) === k).map((m) => (r.metrics[m] as number) ?? 0))))
  return { wins, weakest }
}
/** Winner under a win type, among runs that pass the gate (every metric above its minimum); null when none passes. "top": most metric wins; "balanced": best weakest node. Ties go to the higher overall. */
export function pickWinner(res: CompareManyResult, mode: WinMode): string | null {
  const gated = res.runs.filter((r) => r.passes)
  if (!gated.length) return null
  const { wins, weakest } = winStats(res, gated)
  const score = (r: ManyRun) => (mode === 'top' ? wins.get(r.run_id) ?? 0 : weakest(r))
  return gated.reduce((a, b) => (score(b) > score(a) || (score(b) === score(a) && (b.overall ?? 0) > (a.overall ?? 0)) ? b : a)).run_id
}
/** "highest overall, 87% over 6 metrics" or "weakest node 71%" for the winner of a win type. */
export function winnerNote(res: CompareManyResult, mode: WinMode, id: string): string {
  const gated = res.runs.filter((r) => r.passes)
  const { weakest } = winStats(res, gated)
  const r = gated.find((x) => x.run_id === id)
  if (!r) return ''
  return mode === 'top' ? `highest overall, ${formatRatio(r.overall)} over ${res.shared_metrics.length} metric${res.shared_metrics.length === 1 ? '' : 's'}` : `weakest node ${formatRatio(weakest(r))}`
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
