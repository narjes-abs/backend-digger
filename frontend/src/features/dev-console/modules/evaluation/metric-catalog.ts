import { formatScore } from '../../../../api/format'
import type { MetricGroup, Status } from './eval-types'

// ---------- metrics and targets (docs/evaluation-module.md "Targets") ----------

/** `good`/`bad` are absent for a metric without a target (avg_calls); `lower` marks lower-is-better metrics. */
export interface MetricInfo { name: string; label: string; group: MetricGroup; good?: number; bad?: number; lower?: boolean; hint: string }

/** good: value >= good; bad: value < bad; warn in between. Faithfulness and the context metrics follow common RAGAs guidance; the rest are our call. */
export const METRICS: MetricInfo[] = [
  { name: 'hit_at_k', label: 'hit@k', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'share of questions where an expected API is in the top k' },
  { name: 'recall_at_k', label: 'recall@k', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'share of expected APIs found in the top k' },
  { name: 'mrr', label: 'MRR', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'how high the first expected API ranks (1 = first)' },
  { name: 'context_precision', label: 'context precision', group: 'ragas', good: 0.7, bad: 0.5, hint: 'retrieved chunks that are useful (below 0.7: fix retrieval first)' },
  { name: 'context_recall', label: 'context recall', group: 'ragas', good: 0.7, bad: 0.5, hint: 'needed facts that were retrieved (below 0.7: fix retrieval first)' },
  { name: 'faithfulness', label: 'faithfulness', group: 'ragas', good: 0.8, bad: 0.6, hint: 'answer sticks to the retrieved context (below 0.6 is a problem)' },
  { name: 'answer_relevancy', label: 'answer relevancy', group: 'ragas', good: 0.8, bad: 0.6, hint: 'answer addresses the question' },
  { name: 'semantic_similarity', label: 'semantic similarity', group: 'ragas', good: 0.8, bad: 0.6, hint: 'answer is close in meaning to the reference answer (needs a reference)' },
  { name: 'factual_correctness', label: 'factual correctness', group: 'ragas', good: 0.7, bad: 0.5, hint: 'claims of the answer and the reference agree, both ways (needs a reference)' },
  { name: 'selection_accuracy', label: 'tool selection', group: 'tools', good: 0.85, bad: 0.7, hint: 'share of questions where the agent called exactly the expected tools (none for a no-tool question)' },
  { name: 'args_accuracy', label: 'argument match', group: 'tools', good: 0.8, bad: 0.6, hint: 'share of the expected arguments the agent passed (partial, lenient checks)' },
  { name: 'no_tool_accuracy', label: 'no-tool cases', group: 'tools', good: 0.85, bad: 0.7, hint: 'no-tool questions (greeting, joke, off-domain) where the agent correctly called nothing' },
  { name: 'avg_calls', label: 'avg tool calls', group: 'tools', lower: true, hint: 'tool calls per question; fewer is better at the same quality' },
  { name: 'tool_selection', label: 'tool selection', group: 'tools', good: 0.85, bad: 0.7, hint: '1 = the right tools were called, 0 = not' },
  { name: 'args_match', label: 'argument match', group: 'tools', good: 0.8, bad: 0.6, hint: 'share of expected arguments that matched' },
]
/** Metrics that exist per question; the other tools metrics are summary-only (means over questions). */
export const ROW_ONLY = new Set(['tool_selection', 'args_match'])
export const lowerIsBetter = (name: string): boolean => !!metricInfo(name)?.lower
export const GROUPS: Array<{ id: MetricGroup; label: string }> = [
  { id: 'retrieval', label: 'Retrieval' },
  { id: 'ragas', label: 'RAGAs' },
  { id: 'tools', label: 'Tools' },
]
export const NOT_MEASURED = 'not measured in this run'

export function metricInfo(name: string): MetricInfo | undefined {
  return METRICS.find((m) => m.name === name)
}
export function metricLabel(name: string): string {
  return metricInfo(name)?.label ?? name.replace(/_/g, ' ')
}
export function groupLabel(id: string): string {
  return GROUPS.find((g) => g.id === id)?.label ?? id
}

/** Status of a value against the targets; null (not measured) and unknown metrics have none. */
export function metricStatus(name: string, value: number | null | undefined): Status | null {
  const info = metricInfo(name)
  if (!info || info.good === undefined || info.bad === undefined || value === null || value === undefined || Number.isNaN(value)) return null
  return value >= info.good ? 'good' : value < info.bad ? 'bad' : 'warn'
}

/** The "problem below" level of a metric (its `bad` threshold); undefined for a metric without a target. The only other reader of thresholds besides `metricStatus`. */
export function problemLevel(name: string): number | undefined {
  return metricInfo(name)?.bad
}

/** Target text shown under a tile value. */
export function targetText(name: string): string {
  const info = metricInfo(name)
  if (info?.lower) return 'lower is better, no target'
  return info && info.good !== undefined && info.bad !== undefined ? `target ≥ ${formatScore(info.good)}, problem < ${formatScore(info.bad)}` : 'no target'
}
