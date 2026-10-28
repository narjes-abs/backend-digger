import { useEffect } from 'react'
import { evaluateCompare, sharedPool } from '../evaluation/compare-rules'
import { resultFor } from '../evaluation/compare-engine'
import { formatRatio } from '../../../../api/format'
import { runName, winnerSummary } from '../evaluation/multi-compare'
import { phaseOf, stepPhases } from '../evaluation/phases'
import type { LatestComparisonHandle } from '../evaluation/useLatestComparison'

/** Step suggestion: no chart and no fold, one minimal line in the card's subtitle style naming the best passing run on the metrics of the step's phases. Nothing at all when there is nothing to suggest. */
export function StepWinner({ stepId, cmp }: { stepId: string; cmp: LatestComparisonHandle }) {
  const phases = stepPhases(stepId)
  const { state, load } = cmp
  useEffect(() => { if (phases.length) load() }, [phases.length, load])
  const text = phases.length ? suggestion(phases, state) : null
  return text ? <p className="pipeline-step__desc" role="status" style={{ marginTop: 'var(--space-3)', marginBottom: 0, color: 'var(--ok-text)', fontWeight: 400 }}>{text}</p> : null
}

function suggestion(phases: string[], state: LatestComparisonHandle['state']): string | null {
  if (state.status !== 'ready' || !state.res) return null
  const res = state.res
  // only this step's metrics that every run has, scored by the same rules as Compare
  const metrics = sharedPool(res.runs).filter((m) => phases.includes(phaseOf(m)))
  // a step judged by several phases (the agent: answer and tools) needs every phase scored by every run, else the pick would rest on a part of the step
  if (metrics.length === 0 || phases.some((ph) => !metrics.some((m) => phaseOf(m) === ph))) return null
  const sub = resultFor(res, evaluateCompare(res.runs, metrics).axes)
  const { winner } = winnerSummary(sub)
  return winner ? `Suggested: ${runName(winner)} · ${formatRatio(winner.overall)}` : null
}
