import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RunLines } from './EvalCharts'
import { sortRuns } from './multi-compare'
import type { CompareManyResult, ManyRun } from './eval-types'

const many = (id: string, overall: number | null, metrics: Record<string, number | null>): ManyRun => ({
  run_id: id, label: id, started_at: '', answer_model: `model-${id}`, judge_model: 'j', answer_format: '', testset: 'ts1', questions: 10,
  metrics, overall, passes: true, bad_metrics: [], cost_per_question: 0.01,
})
const res: CompareManyResult = {
  runs: [many('b', 0.7, { faithfulness: 0.9, recall: null }), many('a', 0.9, { faithfulness: 0.8, recall: 0.95 })],
  shared_metrics: ['faithfulness', 'recall'], best_by_metric: { faithfulness: 'b', recall: 'a' }, winner: 'a', warnings: [],
}
const html = () => renderToStaticMarkup(<RunLines res={res} runs={sortRuns(res)} title="Lines title" />)

describe('RunLines', () => {
  it('is a focusable labelled image with one line per run in the legend colours', () => {
    const h = html()
    expect(h).toContain('role="img"')
    expect(h).toContain('aria-label="Lines title"')
    expect(h).toContain('tabindex="0"')
    expect(h.match(/--series:hsl\(/g)?.length).toBeGreaterThanOrEqual(2)
    expect(h).toContain('chart__swatch--series')
  })
  it('rings the best point per group: Overall, faithfulness and recall', () => {
    // 3 ringed points plus the legend key
    expect(html().match(/chart__best-ring/g)).toHaveLength(4)
  })
  it('breaks the line at a missing value and draws one dot per measured value', () => {
    const h = html()
    expect(h.match(/<circle class="chart__pt"/g)).toHaveLength(5)
    expect(h.match(/<polyline/g)).toHaveLength(4) // two segments, the winner's glow and the minimum line
    expect(h.match(/<polyline class="chart__halo"/g)).toHaveLength(1)
  })
  it('keeps each run\'s values readable in the legend', () => {
    expect(html()).toContain('a (model-a): Overall 90%, faithfulness 80%, recall 95%')
  })
  it('shows no hover card until a column is active', () => {
    expect(html()).not.toContain('eval-linecard')
  })
  it('fades non-winners, names the lines only in the side panel, draws the minimum as a line', () => {
    const h = html()
    expect(h).toContain('chart--fade')
    expect(h).not.toContain('eval-line-label')
    expect(h).toContain('chart-legend__row')
    expect(h).toContain('<polyline class="chart__min"')
  })
  it('each run has a checkbox, all checked at first, and All / None shortcuts', () => {
    const h = html()
    expect(h.match(/aria-pressed="true"/g)).toHaveLength(1) // the Top scorer segment
    expect(h.match(/aria-pressed="false"/g)).toHaveLength(1) // only the Balanced win type
    expect(h.match(/type="checkbox"[^>]*checked/g)).toHaveLength(3) // two runs and the minimum line
    expect(h).toContain('>All</button>')
    expect(h).toContain('>None</button>')
  })
})
