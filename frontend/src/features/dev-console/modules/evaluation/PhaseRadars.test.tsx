import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { boxesOf } from './compare-rules'
import { evaluateCompare } from './compare-rules'
import { resultFor } from './compare-engine'
import type { ManyRun } from './eval-types'
import { PhaseRadars } from './PhaseRadars'

const run = (id: string, m: Record<string, number>): ManyRun => ({ run_id: id, label: id, started_at: '', answer_model: 'm', judge_model: 'j', answer_format: 'x', testset: null, questions: 20, metrics: m, overall: 0.8, passes: true, bad_metrics: [], cost_per_question: null })
const metrics = ['hit_at_k', 'recall_at_k', 'mrr', 'faithfulness', 'answer_relevancy', 'brand_new_metric']
const runs = [run('a', Object.fromEntries(metrics.map((m) => [m, 0.9]))), run('b', Object.fromEntries(metrics.map((m) => [m, 0.7])))]
const o = evaluateCompare(runs)
const html = renderToStaticMarkup(<PhaseRadars res={resultFor({ runs, warnings: [] }, o.axes)} plans={boxesOf(o)} />)

describe('PhaseRadars', () => {
  it('builds boxes from the data, including a metric it has never seen', () => {
    for (const p of ['Retrieval', 'Generation', 'Other']) expect(html).toContain(`>${p} <`)
  })
  it('each box uses the chart for its own count: radar for 3, line chart for 2, compact table for 1', () => {
    expect(html.match(/class="chart-radar"/g)).toHaveLength(1)
    expect(html.match(/class="metric-chart[ "]/g)).toHaveLength(3)
    expect(html.match(/<table class="dc-table chart-values"/g)).toHaveLength(1)
    expect(html).toContain('Generation: 2 metrics compared')
  })
  it('has one shared right section with a checkbox per run', () => {
    expect(html.match(/<aside class="chart-panel/g)).toHaveLength(1)
    expect(html.match(/type="checkbox"/g)).toHaveLength(2)
  })
})
