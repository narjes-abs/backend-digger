import type { CompareManyResult, EvalRun, ManyRun } from './eval-types'
import { metricLabel } from './eval-logic'

export const MIN_RUNS = 2
export const MAX_RUNS = 10
export const OVERALL = 'overall'
const NO_TESTSET = '(unknown)'

/** The test set a run belongs to: the reported id, else a fingerprint of its question ids, else "(unknown)". */
export function testsetOf(r: Pick<EvalRun, 'testset' | 'rows'>): string {
  if (r.testset) return r.testset
  const ids = (r.rows ?? []).map((x) => x.question_id)
  return ids.length ? `${ids.length} questions: ${[...ids].sort().slice(0, 3).join(', ')}${ids.length > 3 ? '...' : ''}` : NO_TESTSET
}

/** Finished runs, newest first (unfinished are hidden). */
export function finishedRuns(runs: EvalRun[]): EvalRun[] {
  return runs.filter((r) => r.status === 'done').sort((a, b) => b.started_at.localeCompare(a.started_at))
}

/** Distinct test sets of the finished runs, the newest run's first. */
export function testsetOptions(done: EvalRun[]): string[] {
  return [...new Set(done.map(testsetOf))]
}

/** Finished runs of one test set (all when `testset` is empty), newest first. */
export function runsForTestset(done: EvalRun[], testset: string): EvalRun[] {
  return testset ? done.filter((r) => testsetOf(r) === testset) : done
}

/** The newest `n` runs of the list (n clamped to 2-10), as ids. */
export function lastN(done: EvalRun[], n: number): string[] {
  const k = Math.min(MAX_RUNS, Math.max(MIN_RUNS, Math.floor(n) || MIN_RUNS))
  return done.slice(0, k).map((r) => r.run_id)
}

export const canCompare = (ids: string[]): boolean => ids.length >= MIN_RUNS && ids.length <= MAX_RUNS

/** Toggle an id; selecting past the maximum is ignored. */
export function toggleId(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id)
  return ids.length >= MAX_RUNS ? ids : [...ids, id]
}

export const runName = (r: Pick<ManyRun, 'label' | 'run_id'>): string => r.label || r.run_id
export const runModel = (r: Pick<ManyRun, 'answer_model'>): string => r.answer_model || 'unknown model'

/** Table order: winner first, then overall high to low (runs without a score last). */
export function sortRuns(res: Pick<CompareManyResult, 'runs' | 'winner'>): ManyRun[] {
  const rank = (r: ManyRun) => (r.overall === null || r.overall === undefined ? -1 : r.overall)
  return [...res.runs].sort((a, b) => (b.run_id === res.winner ? 1 : 0) - (a.run_id === res.winner ? 1 : 0) || rank(b) - rank(a))
}

/** The winner, or none: then the closest run (highest overall) with how many metrics it misses. */
export function winnerSummary(res: CompareManyResult): { winner: ManyRun | null; closest: ManyRun | null } {
  const sorted = sortRuns(res)
  const winner = res.winner ? sorted.find((r) => r.run_id === res.winner) ?? null : null
  return { winner, closest: winner ? null : sorted[0] ?? null }
}

export interface ChartGroup { key: string; label: string; values: Array<number | null> }
/** Chart data: an "Overall" group first, then one group per shared metric; one value per run in `runs` order. */
export function chartGroups(res: CompareManyResult, runs: ManyRun[] = sortRuns(res)): ChartGroup[] {
  return [
    { key: OVERALL, label: 'Overall', values: runs.map((r) => r.overall ?? null) },
    ...res.shared_metrics.map((m) => ({ key: m, label: metricLabel(m), values: runs.map((r) => r.metrics[m] ?? null) })),
  ]
}

export const pct = (v: number | null | undefined): string => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`)

/** URL params for "Compare these two in detail": A = the older run (baseline), B = the newer (candidate). */
export function pairParams(ids: string[], runs: Array<Pick<EvalRun, 'run_id' | 'started_at'>>): { a: string; b: string } | null {
  if (ids.length !== 2) return null
  const at = (id: string) => runs.find((r) => r.run_id === id)?.started_at ?? ''
  const [a, b] = [...ids].sort((x, y) => at(x).localeCompare(at(y)))
  return { a, b }
}

/** The one line under the winner: "Best: <run> · <overall>", or the closest run when none passes every metric. */
export function bestLine(res: CompareManyResult): string {
  const { winner, closest } = winnerSummary(res)
  if (winner) return `Best: ${runName(winner)} · ${pct(winner.overall)}`
  return closest ? `No run passes all metrics. Closest: ${runName(closest)} · ${pct(closest.overall)}` : 'No run passes all metrics.'
}

/** Every metric of one run in a sentence (hover and screen-reader text of a legend entry). */
export function runMetricsText(r: ManyRun, shared: string[]): string {
  return `${runName(r)} (${runModel(r)}): Overall ${pct(r.overall)}, ${shared.map((m) => `${metricLabel(m)} ${pct(r.metrics[m])}`).join(', ')}`
}
