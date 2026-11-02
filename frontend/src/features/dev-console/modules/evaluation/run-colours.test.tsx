import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RunLines } from './EvalCharts'
import { PhaseRadars } from './PhaseRadars'
import { sortRuns } from './multi-compare'
import type { CompareManyResult, ManyRun } from './eval-types'

const many = (id: string, overall: number, metrics: Record<string, number | null>): ManyRun => ({
  run_id: id, label: id, started_at: '', answer_model: `model-${id}`, judge_model: 'j', answer_format: '', testset: 'ts1', questions: 10,
  metrics, overall, passes: true, bad_metrics: [], cost_per_question: 0.01,
})
const m = (x: number) => ({ faithfulness: x, recall: x, precision: x, mrr: x })
// the comparison's own order is b, a, c; the line chart sorts best first (c, a, b)
const res: CompareManyResult = {
  runs: [many('b', 0.5, m(0.5)), many('a', 0.7, m(0.7)), many('c', 0.9, m(0.9))],
  shared_metrics: ['faithfulness', 'recall', 'precision', 'mrr'], best_by_metric: {}, winner: 'c', warnings: [],
}

/** run id -> the colour of its legend swatch (line chart: the side legend row; phase boxes: the chip under the chart) */
function colours(html: string, kind: 'legend' | 'chip'): Record<string, string> {
  const out: Record<string, string> = {}
  for (const run of ['a', 'b', 'c']) {
    const re = kind === 'legend' ? new RegExp(`aria-label="Show (?:🏆 )?${run}"[^>]*/><span class="chart__swatch chart__swatch--series" style="--series:([^"]+)"`)
      : new RegExp(`<li title="${run}"><span class="chart__swatch chart__swatch--series" style="--series:([^"]+)"`)
    const m = html.match(re)
    if (m) out[run] = m[1]
  }
  return out
}

describe('run colours across the compare charts', () => {
  it('paints a run in the same colour in the line chart and in the phase boxes', () => {
    const lines = colours(renderToStaticMarkup(<RunLines res={res} runs={sortRuns(res)} title="t" />), 'legend')
    const phases = colours(renderToStaticMarkup(<PhaseRadars res={res} plans={[{ id: 'p', label: 'Retrieval', axes: ['faithfulness', 'recall', 'precision'], ladder: 'phase', chart: 'radar' }]} />), 'chip')
    expect(Object.keys(lines).sort()).toEqual(['a', 'b', 'c'])
    expect(phases).toEqual(lines)
    expect(new Set(Object.values(lines)).size).toBe(3)
  })
})
