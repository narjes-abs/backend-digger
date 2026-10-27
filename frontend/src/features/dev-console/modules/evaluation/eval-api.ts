import { request } from '../../../../api/dev-real'
import type { CompareManyResult, CompareResult, EvalRun, NewRunBody, TestQuestion } from './eval-types'

const json = { 'Content-Type': 'application/json' }
const enc = encodeURIComponent

/** The spec says "test set"; accept a bare list or {questions: [...]}. */
export async function getTestset(): Promise<TestQuestion[]> {
  const r = await request<TestQuestion[] | { questions?: TestQuestion[] }>('/eval/testset')
  return Array.isArray(r) ? r : (r.questions ?? [])
}
export const putTestset = (q: TestQuestion[]) => request<unknown>('/eval/testset', { method: 'PUT', headers: json, body: JSON.stringify(q) })
export const startRun = (body: NewRunBody) => request<{ run_id: string }>('/eval/runs', { method: 'POST', headers: json, body: JSON.stringify(body) })
export const listRuns = () => request<EvalRun[]>('/eval/runs')
export const getRun = (id: string) => request<EvalRun>(`/eval/runs/${enc(id)}`)
export const deleteRun = (id: string) => request<unknown>(`/eval/runs/${enc(id)}`, { method: 'DELETE' })
export const compareRuns = (a: string, b: string) => request<CompareResult>(`/eval/compare?a=${enc(a)}&b=${enc(b)}`)
/**
 * The API's `metrics` holds only the metrics every run has, so the rules in `compare-rules` could never see what a run lacks
 * (the "Compare without run X" suggestion and the "left out" notes). Use each run's own values; older backends without `own_metrics` keep `metrics`.
 */
export const withOwnMetrics = (res: CompareManyResult): CompareManyResult => ({ ...res, runs: res.runs.map((r) => (r.own_metrics ? { ...r, metrics: r.own_metrics } : r)) })
export const compareMany = (runIds: string[]) => request<CompareManyResult>('/eval/compare-many', { method: 'POST', headers: json, body: JSON.stringify({ run_ids: runIds }) }).then(withOwnMetrics)
