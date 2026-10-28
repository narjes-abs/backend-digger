import { metricInfo } from './metric-catalog'
import type { CompareManyResult } from './eval-types'

export interface PhaseGroup { id: string; label: string; metrics: string[] }

const ORDER: Array<{ id: string; label: string }> = [
  { id: 'retrieval', label: 'Retrieval' },
  { id: 'generation', label: 'Generation' },
  { id: 'check', label: 'Answer check' },
  { id: 'tools', label: 'Tools' },
  { id: 'other', label: 'Other' },
]
/** Metrics whose phase is not their group: the RAGAs context metrics judge retrieval. */
const PHASE_OF: Record<string, string> = {
  context_precision: 'retrieval', context_recall: 'retrieval',
  pass_first_rate: 'check', retry_recovery: 'check', no_partial_answer: 'check',
}
const BY_GROUP: Record<string, string> = { retrieval: 'retrieval', ragas: 'generation', tools: 'tools' }
/** Phase of a metric: an explicit entry, else its group, else "other", so metrics added later land somewhere sensible. */
export const phaseOf = (metric: string): string => PHASE_OF[metric] ?? BY_GROUP[metricInfo(metric)?.group ?? ''] ?? 'other'

/** The shared metrics of a comparison split by phase, in a fixed phase order; empty phases are left out. */
export function phaseGroups(res: Pick<CompareManyResult, 'shared_metrics'>): PhaseGroup[] {
  return ORDER.map((p) => ({ ...p, metrics: res.shared_metrics.filter((m) => phaseOf(m) === p.id) })).filter((p) => p.metrics.length > 0)
}

const STEP_PHASES: Record<string, string[]> = { retrieval: ['retrieval'], agent: ['generation', 'tools'], answer_check: ['check'] }
/** Evaluation phases a pipeline step is judged by; empty for steps without metrics. */
export const stepPhases = (stepId: string): string[] => STEP_PHASES[stepId] ?? []
