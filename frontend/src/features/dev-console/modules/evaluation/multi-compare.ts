import type { CompareManyResult, EvalRun, ManyRun } from './eval-types'
import { formatRatio } from '../../../../api/format'
import { metricInfo, metricLabel } from './eval-logic'

export const MIN_RUNS = 2
export const MAX_RUNS = 20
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

/** The newest `n` runs of the list (n clamped to 2-20), as ids. */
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
/** Chart name of a model: "openai/gpt-5-mini" -> "gpt-5-mini"; the selector keeps its prefix: "jev/openai/gpt-5-mini" -> "jev/gpt-5-mini". */
export function shortModel(id: string): string {
  const [head, ...rest] = id.split('/')
  return head === 'jev' && rest.length ? `jev/${shortModel(rest.join('/'))}` : id.split('/').pop() || id
}
const JUDGE_MODE: Record<string, string> = { single: 'sgl' }
/** Subtitle of a run's row, abbreviated: "J: sgl · gpt-5-mini" (J = judge, then judge mode and short judge model; "sgl" = single-call judge). */
export const runJudge = (r: Pick<ManyRun, 'judge_model' | 'judge_mode'>): string =>
  r.judge_model ? `J: ${r.judge_mode ? `${JUDGE_MODE[r.judge_mode] ?? r.judge_mode} · ` : ''}${shortModel(r.judge_model)}` : 'J: none'
export const runModel = (r: Pick<ManyRun, 'answer_model'>): string => (r.answer_model ? shortModel(r.answer_model) : 'unknown model')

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

export const pct = (v: number | null | undefined): string => formatRatio(v)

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

export interface LineSeries { id: string; values: Array<number | null> }
/** Line chart data: one value list per run in `runs` order, aligned with `chartGroups` (null = not measured, breaks the line). */
export function lineSeries(res: CompareManyResult, runs: ManyRun[] = sortRuns(res)): LineSeries[] {
  const groups = chartGroups(res, runs)
  return runs.map((r, i) => ({ id: r.run_id, values: groups.map((g) => g.values[i]) }))
}

/** Best run id per group: the reported best for a metric (else the highest value); the highest overall for Overall. */
export function bestByGroup(res: CompareManyResult, runs: ManyRun[] = sortRuns(res)): Record<string, string> {
  const out: Record<string, string> = {}
  for (const g of chartGroups(res, runs)) {
    const reported = g.key === OVERALL ? undefined : res.best_by_metric[g.key]
    let at = reported ? runs.findIndex((r) => r.run_id === reported) : -1
    if (at < 0) g.values.forEach((v, i) => { if (v !== null && (at < 0 || v > (g.values[at] as number))) at = i })
    if (at >= 0) out[g.key] = runs[at].run_id
  }
  return out
}

export interface HoverRow { id: string; name: string; model: string; value: number | null; isBest: boolean; deltaToBest: number | null; cost: number | null; winner: boolean }
/** Hover card rows of one group: every run, value high to low (runs without a value last), delta to the best in points. */
export function hoverCard(res: CompareManyResult, runs: ManyRun[], groupKey: string): HoverRow[] {
  const g = chartGroups(res, runs).find((x) => x.key === groupKey)
  if (!g) return []
  const bestId = bestByGroup(res, runs)[groupKey]
  const bestAt = runs.findIndex((r) => r.run_id === bestId)
  const best = bestAt >= 0 ? g.values[bestAt] : null
  const rows = runs.map((r, i): HoverRow => {
    const value = g.values[i]
    return {
      id: r.run_id, name: runName(r), model: runModel(r), value, isBest: r.run_id === bestId && value !== null,
      deltaToBest: value === null || best === null ? null : Math.round((value - best) * 100),
      cost: r.cost_per_question, winner: r.run_id === res.winner,
    }
  })
  // Array.sort is stable: equal values keep the table order
  return rows.sort((a, b) => (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) || (b.value ?? 0) - (a.value ?? 0))
}

/** Minimum acceptable value of a chart group: the metric's "problem below" level; Overall = mean of the shared metrics' levels. Null when no target. */
export function minAcceptable(groupKey: string, shared: string[]): number | null {
  if (groupKey === OVERALL) {
    const lv = shared.map((m) => metricInfo(m)?.bad).filter((v): v is number => v !== undefined)
    return lv.length ? lv.reduce((a, b) => a + b, 0) / lv.length : null
  }
  return metricInfo(groupKey)?.bad ?? null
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
  return mode === 'top' ? `highest overall, ${pct(r.overall)} over ${res.shared_metrics.length} metric${res.shared_metrics.length === 1 ? '' : 's'}` : `weakest node ${pct(weakest(r))}`
}
