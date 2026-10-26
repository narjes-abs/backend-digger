import { describe, expect, it } from 'vitest'
import type { CompareMetric, EvalRun, RunRow } from './eval-types'
import {
  bestIndex, configChips, costHint, formatCalls, lowerIsBetter, parseToolsText, toolsSummary, toolsVerdict, defaultPair, deltaDirection, deltaOf, exportTestsetJson, formatDelta, formatFlipped, formatMetric, fromForm,
  withPair, groupCompare, keyMetrics, metricStatus, nextId, parseTestsetJson, progressOf, resolveRunAlias, runMetrics, targetText, toForm, trendPoints, validateTestset,
  verdictLine, weakestQuestions, winnerLabel, winnerOf, answerFormatOf, checkRates, formatMismatchText,
} from './eval-logic'

const run = (id: string, at: string, faith: number | null, extra: Partial<EvalRun> = {}): EvalRun => ({
  run_id: id, label: id, started_at: at, status: 'done', config: { answerer: 'simple_rag', modes: ['hybrid'], k: 8, groups: ['retrieval', 'ragas'] },
  summary: { retrieval: { hit_at_k: 0.9, recall_at_k: 0.8, mrr: 0.7 }, ragas: { faithfulness: faith, answer_relevancy: null } }, ...extra,
})

describe('status by thresholds', () => {
  it('faithfulness: >= 0.8 good, < 0.6 bad', () => {
    expect(metricStatus('faithfulness', 0.8)).toBe('good')
    expect(metricStatus('faithfulness', 0.7)).toBe('warn')
    expect(metricStatus('faithfulness', 0.6)).toBe('warn')
    expect(metricStatus('faithfulness', 0.59)).toBe('bad')
  })
  it('context metrics: < 0.7 is bad', () => {
    expect(metricStatus('context_recall', 0.69)).toBe('bad')
    expect(metricStatus('context_precision', 0.75)).toBe('warn')
  })
  it('null and unknown have no status', () => {
    expect(metricStatus('faithfulness', null)).toBeNull()
    expect(metricStatus('nope', 0.5)).toBeNull()
    expect(formatMetric(null)).toBe('–')
    expect(formatMetric(0.834)).toBe('0.83')
    expect(targetText('faithfulness')).toContain('0.80')
  })
  it('runMetrics keeps null as not measured and prefers backend status', () => {
    const r = run('a', '2026-01-01', 0.9, { summary: { ragas: { faithfulness: 0.9, answer_relevancy: null }, status: { faithfulness: 'warn' } } })
    const m = runMetrics(r.summary)
    expect(m.find((x) => x.name === 'faithfulness')).toMatchObject({ value: 0.9, status: 'warn' })
    expect(m.find((x) => x.name === 'answer_relevancy')).toMatchObject({ value: null, status: null })
    expect(m.some((x) => x.group === 'retrieval')).toBe(false)
    expect(keyMetrics(run('b', '2026-01-01', 0.5)).map((x) => x.name)).toEqual(['hit_at_k', 'faithfulness'])
  })
})

describe('delta, winner, verdict', () => {
  it('direction', () => {
    expect(deltaDirection(0.1)).toBe('good')
    expect(deltaDirection(-0.1)).toBe('bad')
    expect(deltaDirection(0.001)).toBe('tie')
    expect(deltaDirection(null)).toBe('tie')
    expect(deltaDirection(0.5, true)).toBe('bad')
    expect(deltaDirection(-5, true)).toBe('good')
  })
  it('format and compute delta', () => {
    expect(formatDelta(0.123)).toBe('+0.12')
    expect(formatDelta(-0.05)).toBe('-0.05')
    expect(formatDelta(0.001)).toBe('0.00')
    expect(formatDelta(null)).toBe('–')
    expect(deltaOf(0.5, 0.75)).toBe(0.25)
    expect(deltaOf(null, 0.75)).toBeNull()
  })
  const m = (better: CompareMetric['better'], a: number | null, b: number | null, group = 'ragas'): CompareMetric => ({ group, name: 'faithfulness', a, b, delta: deltaOf(a, b), better })
  it('winner uses backend value, else delta', () => {
    expect(winnerOf(m('a', 0.5, 0.9))).toBe('a')
    expect(winnerOf(m(null, 0.5, 0.9))).toBe('b')
    expect(winnerOf(m(null, 0.5, 0.5))).toBe('tie')
    expect(winnerOf(m(null, null, 0.5))).toBeNull()
    expect(winnerLabel('b', 'base', 'hybrid')).toBe('hybrid wins')
  })
  it('verdict: backend text first, else a count', () => {
    expect(verdictLine([], 'A', 'B', ' B is better ')).toBe('B is better')
    expect(verdictLine([m('b', 0.5, 0.9), m('b', 0.5, 0.9), m('a', 0.9, 0.5)], 'A', 'B')).toBe('B is better on 2 of 3 metrics.')
    expect(verdictLine([m('a', 1, 0), m('b', 0, 1)], 'A', 'B')).toContain('level')
    expect(verdictLine([], 'A', 'B')).toBe('No metric could be compared.')
  })
  it('groups in order', () => {
    expect(groupCompare([m('a', 1, 0, 'ragas'), m('a', 1, 0, 'retrieval')]).map((g) => g.group)).toEqual(['retrieval', 'ragas'])
  })
  it('flipped formatting', () => {
    const f = formatFlipped({ question_id: 'q1', metric: 'faithfulness', a: 0.6, b: 0.9 }, { q1: 'How to refund?' })
    expect(f.text).toBe('How to refund? - faithfulness: 0.60 → 0.90 (improved)')
    expect(f.direction).toBe('good')
    expect(formatFlipped({ question_id: 'q2', metric: 'mrr', a: 1, b: null }).text).toBe('q2 - MRR: 1.00 → – (not comparable)')
    expect(formatFlipped({ question_id: 'q2', metric: 'mrr', a: 1, b: 0 }).direction).toBe('bad')
  })
})

describe('weakest questions', () => {
  const rows: RunRow[] = [
    { question_id: 'q1', question: 'one', metrics: { faithfulness: 0.9, context_recall: 1 } },
    { question_id: 'q2', question: 'two', metrics: { faithfulness: 0.2, context_recall: 0.6 } },
    { question_id: 'q3', question: 'three', metrics: { faithfulness: null } },
    { question_id: 'q4', question: 'four', metrics: { faithfulness: 0.5 } },
  ]
  it('uses summary.weakest when given', () => {
    const w = weakestQuestions({ summary: { weakest: ['q4', 'q9'] }, rows })
    expect(w.map((x) => x.id)).toEqual(['q4', 'q9'])
    expect(w[0].worst).toEqual({ name: 'faithfulness', value: 0.5 })
  })
  it('otherwise lowest mean first, skipping unmeasured rows', () => {
    const w = weakestQuestions({ rows }, 2)
    expect(w.map((x) => x.id)).toEqual(['q2', 'q4'])
    expect(w[0].mean).toBeCloseTo(0.4)
    expect(w[0].worst?.name).toBe('faithfulness')
  })
  it('a row with an error counts', () => {
    expect(weakestQuestions({ rows: [{ question_id: 'e', question: 'x', error: 'boom' }, ...rows] }, 1)[0].id).toBe('e')
  })
})

describe('trends and runs', () => {
  const runs = [run('r2', '2026-02-01', 0.9), run('r1', '2026-01-01', 0.6), run('r3', '2026-03-01', null), run('x', '2026-04-01', 1, { status: 'failed' })]
  it('trend points: done runs, oldest first, null kept', () => {
    const p = trendPoints(runs, 'faithfulness')
    expect(p.map((x) => x.run_id)).toEqual(['r1', 'r2', 'r3'])
    expect(p.map((x) => x.value)).toEqual([0.6, 0.9, null])
    expect(bestIndex(p)).toBe(1)
    expect(bestIndex([{ run_id: 'a', label: 'a', value: null }])).toBe(-1)
  })
  it('default pair is [older, newer] of the two latest done runs', () => {
    expect(defaultPair(runs)).toEqual(['r2', 'r3'])
    expect(defaultPair([runs[0]])).toBeNull()
  })
  it('chips, progress, cost hint', () => {
    expect(configChips(runs[0])).toEqual(['simple_rag', 'hybrid', 'k=8', 'retrieval', 'ragas'])
    expect(progressOf({ done: 3, total: 12 })).toBe(0.25)
    expect(progressOf({})).toBe(0)
    expect(costHint(12, ['retrieval'], 2)).toContain('24 searches')
    expect(costHint(12, ['ragas'], 1)).toContain('60 LLM calls')
    expect(costHint(12, [], 1)).toBe('Pick at least one group.')
    expect(costHint(0, ['ragas'], 1)).toBe('The test set is empty.')
  })
})

describe('test set editing', () => {
  const q = { id: 'q1', question: 'How?', expected_apis: ['POST /a', 'GET /b'], expected_sources: ['a.md'], reference: 'ref', expected_tool: null, expected_tools: null, tags: ['x'] }
  it('form round trip', () => {
    expect(fromForm(toForm(q))).toEqual(q)
    expect(fromForm({ id: ' q2 ', question: ' Q ', apis: ' a , ,b', sources: '', reference: '', tags: '', expected_tool: null, tools: '' }).expected_apis).toEqual(['a', 'b'])
  })
  it('validation: required and unique ids', () => {
    const f = toForm(q)
    expect(validateTestset([f]).size).toBe(0)
    const v = validateTestset([f, { ...f }, { ...f, id: '', question: '' }])
    expect(v.get(0)).toEqual(['id must be unique'])
    expect(v.get(2)).toEqual(['id is required', 'question is required'])
  })
  it('next id skips taken ones', () => {
    expect(nextId([{ id: 'q1' }, { id: 'q3' }])).toBe('q4')
    expect(nextId([])).toBe('q1')
  })
  it('import and export', () => {
    expect(parseTestsetJson(exportTestsetJson([q]))).toEqual([q])
    expect(parseTestsetJson('{"questions":[{"question":"Hi"}]}')).toEqual([{ id: 'q1', question: 'Hi', expected_apis: [], expected_sources: [], reference: '', expected_tool: null, expected_tools: null, tags: [] }])
    expect(() => parseTestsetJson('nope')).toThrow('not valid JSON')
    expect(() => parseTestsetJson('{}')).toThrow('list')
    expect(() => parseTestsetJson('[{"id":"a"}]')).toThrow('no question')
    expect(() => parseTestsetJson('[1]')).toThrow('not an object')
  })
})

describe('tools metrics', () => {
  it('targets: selection >= 0.85 good, < 0.7 bad; avg_calls has none and is lower-is-better', () => {
    expect(metricStatus('selection_accuracy', 0.85)).toBe('good')
    expect(metricStatus('selection_accuracy', 0.75)).toBe('warn')
    expect(metricStatus('selection_accuracy', 0.69)).toBe('bad')
    expect(metricStatus('avg_calls', 1.5)).toBeNull()
    expect(targetText('avg_calls')).toContain('lower is better')
    expect(targetText('selection_accuracy')).toContain('0.85')
    expect(lowerIsBetter('avg_calls')).toBe(true)
    expect(lowerIsBetter('selection_accuracy')).toBe(false)
  })
  it('run tiles list the four summary metrics, not the per-question ones', () => {
    const m = runMetrics({ tools: { selection_accuracy: 0.9, args_accuracy: null, no_tool_accuracy: 1, avg_calls: 1.4 }, status: { selection_accuracy: 'good' } })
    expect(m.map((x) => x.name)).toEqual(['selection_accuracy', 'args_accuracy', 'no_tool_accuracy', 'avg_calls'])
    expect(m[1]).toMatchObject({ value: null, status: null })
    expect(m[0]).toMatchObject({ value: 0.9, status: 'good' })
  })
  it('fewer calls is a good delta', () => {
    expect(deltaDirection(-1, lowerIsBetter('avg_calls'))).toBe('good')
  })
  it('parses the tools editor: blank = not checked, [] = none expected, errors are readable', () => {
    expect(parseToolsText('')).toEqual({ value: null })
    expect(parseToolsText(' [] ')).toEqual({ value: [] })
    expect(parseToolsText('[{"name":"find_api","args":{"method_or_path":"/v2/x"}}]')).toEqual({ value: [{ name: 'find_api', args: { method_or_path: '/v2/x' } }] })
    expect(parseToolsText('{')).toMatchObject({ error: expect.stringContaining('not valid JSON') })
    expect(parseToolsText('{"name":"x"}')).toMatchObject({ error: expect.stringContaining('list') })
    expect(parseToolsText('[{"args":{}}]')).toMatchObject({ error: expect.stringContaining('"name"') })
    expect(parseToolsText('[{"name":"a","args":[1]}]')).toMatchObject({ error: expect.stringContaining('object') })
  })
  it('form round trip keeps null and [] apart; bad tools text blocks saving', () => {
    const base = { id: 'q', question: 'Q', expected_apis: [], expected_sources: [], reference: '', expected_tool: null, tags: [] }
    expect(fromForm(toForm({ ...base, expected_tools: [] })).expected_tools).toEqual([])
    expect(fromForm(toForm({ ...base, expected_tools: null })).expected_tools).toBeNull()
    const f = toForm({ ...base, expected_tools: [{ name: 'who_owns', args: { api_or_topic: 'x' } }] })
    expect(fromForm(f).expected_tools).toEqual([{ name: 'who_owns', args: { api_or_topic: 'x' } }])
    expect(validateTestset([{ ...f, tools: '[oops' }]).get(0)?.[0]).toContain('expected tools')
    expect(validateTestset([f]).size).toBe(0)
  })
  it('imports expected_tools from JSON and rejects a malformed one', () => {
    const ok = parseTestsetJson('[{"question":"Hi","expected_tools":[]},{"question":"B","expected_tools":[{"name":"find_api"}]}]')
    expect(ok[0].expected_tools).toEqual([]) // keeps "no tool expected"
    expect(ok[1].expected_tools).toEqual([{ name: 'find_api' }])
    expect(() => parseTestsetJson('[{"question":"Hi","expected_tools":[{"args":{}}]}]')).toThrow(/Item 1/)
  })
  it('summaries and verdicts', () => {
    expect(toolsSummary(null)).toBe('not checked')
    expect(toolsSummary([])).toBe('no tool')
    expect(toolsSummary([{ name: 'find_api', args: { method_or_path: 'x' } }, { name: 'who_owns' }])).toBe('find_api(method_or_path), who_owns')
    expect(formatCalls([{ name: 'find_api', args: { method_or_path: 'GET /a' } }, { name: 'who_owns', args: {} }])).toEqual(['find_api({"method_or_path":"GET /a"})', 'who_owns()'])
    const t = (called: string[], expected: string[] | null, over = 0) => ({ called: called.map((name) => ({ name, args: {} })), expected: expected && expected.map((name) => ({ name })), over_call: over })
    expect(toolsVerdict(t([], null))).toBeNull()
    expect(toolsVerdict(t(['find_api'], ['find_api']))).toBe('right tools')
    expect(toolsVerdict(t(['find_api', 'find_api'], ['find_api'], 1))).toBe('right tools, 1 extra call')
    expect(toolsVerdict(t(['who_owns'], []))).toBe('called a tool, none expected')
    expect(toolsVerdict(t([], ['find_api']))).toBe('no tool called, one expected')
    expect(toolsVerdict(t(['who_owns'], ['find_api']))).toBe('wrong tools')
    expect(toolsVerdict(t([], []))).toBe('right tools')
  })
  it('cost hint mentions the agent and the free tools check', () => {
    const h = costHint(26, ['retrieval', 'ragas', 'tools'], 1, 'agent')
    expect(h).toContain('agent: about 78 model calls')
    expect(h).toContain('tools: checked in code, free')
  })
})

describe('run aliases in the URL', () => {
  const runs = [run('r1', '2026-01-01', 0.6), run('r3', '2026-03-01', 0.8), run('r2', '2026-02-01', 0.9), run('x', '2026-04-01', 1, { status: 'running' })]
  it('latest / previous are the newest finished runs', () => {
    expect(resolveRunAlias('latest', runs)).toBe('r3')
    expect(resolveRunAlias('previous', runs)).toBe('r2')
  })
  it('real ids pass through; missing runs give undefined', () => {
    expect(resolveRunAlias('r1', runs)).toBe('r1')
    expect(resolveRunAlias(null, runs)).toBeUndefined()
    expect(resolveRunAlias('latest', [])).toBeUndefined()
    expect(resolveRunAlias('previous', [runs[0]])).toBeUndefined()
  })
})

describe('answer format and format mismatch', () => {
  const a = run('a', '2026-10-01T00:00:00Z', 0.8, { answer_format: 'structured-v1' })
  const b = run('b', '2026-10-02T00:00:00Z', 0.8)
  it('a run without the field is free-text', () => {
    expect(answerFormatOf(a)).toBe('structured-v1')
    expect(answerFormatOf(b)).toBe('free-text')
  })
  it('warns with both formats when they differ', () => {
    expect(formatMismatchText({ a: b, b: a, format_mismatch: true, formats: { a: 'free-text', b: 'structured-v1' } })).toBe('These runs used different answer formats (free-text vs structured-v1); scores are not like-for-like.')
  })
  it('derives the formats from the runs when the response has none, and stays quiet when they match', () => {
    expect(formatMismatchText({ a: b, b: a })).toContain('(free-text vs structured-v1)')
    expect(formatMismatchText({ a, b: a, format_mismatch: false })).toBeNull()
    expect(formatMismatchText({ a: b, b })).toBeNull()
  })
  it('trusts format_mismatch=false from the backend', () => {
    expect(formatMismatchText({ a: b, b: a, format_mismatch: false })).toBeNull()
  })
})

describe('checkRates', () => {
  it('formats the three rates, null without a check', () => {
    expect(checkRates({ answer_check: { pass_first_pct: 82, retried_pct: 12.25, partial_pct: 5.75 } })?.map((r) => r.value)).toEqual(['82.0%', '12.3%', '5.8%'])
    expect(checkRates({ answer_check: null })).toBeNull()
    expect(checkRates(undefined)).toBeNull()
  })
})

describe('withPair', () => {
  it('keeps the tab param and sets a and b', () => {
    const next = withPair(new URLSearchParams('tab=compare&a=old'), 'r1', 'r2')
    expect(next.get('tab')).toBe('compare')
    expect(next.get('a')).toBe('r1')
    expect(next.get('b')).toBe('r2')
  })
})
