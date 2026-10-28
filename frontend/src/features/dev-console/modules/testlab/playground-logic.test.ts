import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '../../../../api/types'
import { bestSummary, checkSummary, compareTraces, estimateCost, foldEvents, formatCost, priceFor, traceFromMock } from './playground-logic'
import { pricingFromConfig } from '../../../../api/playground-api'
import type { AnswerData } from '../../../../api/types'
import type { TimedEvent } from './playground-logic'

let seq = 0
const ev = (type: string, data: unknown, at: number): TimedEvent => ({ event: { v: 1, session_id: 's', seq: seq++, type, data } as unknown as ChatEvent, at })

const answer: TimedEvent[] = [
  ev('status', { stage: 'retrieving', label: 'Understanding' }, 0),
  ev('status', { stage: 'thinking', label: 'Thinking' }, 400),
  ev('status', { stage: 'calling_tool', label: 'Searching' }, 900),
  ev('tool_call', { call_id: 'c1', name: 'find_api', args: { q: 'orders' } }, 900),
  ev('tool_result', { call_id: 'c1', name: 'find_api', ok: true, result: { results: [1, 2] }, ms: 300 }, 1200),
  ev('source', { id: 'k1', title: 'orders.yaml', location: 'L10', snippet: '', score: 0.8 }, 1210),
  ev('source', { id: 'k1', title: 'orders.yaml', location: 'L10', snippet: '', score: 0.8 }, 1211),
  ev('result', { api_key: 'POST /orders', group: 'swagger_postman' }, 1220),
  ev('status', { stage: 'writing', label: 'Writing' }, 1500),
  ev('token', { text: 'Use ' }, 1600),
  ev('token', { text: 'POST /orders.' }, 1700),
  ev('done', { message_id: 'm', usage: { input_tokens: 1000, output_tokens: 200 } }, 2000),
]

describe('foldEvents', () => {
  const t = foldEvents(answer)
  it('closes each stage at the next status and the last at the end', () => {
    expect(t.stages.map((s) => [s.stage, s.ms])).toEqual([['retrieving', 400], ['thinking', 500], ['calling_tool', 600], ['writing', 500]])
    expect(t.totalMs).toBe(2000)
  })
  it('joins tool call and result, sizes the result', () => {
    expect(t.tools).toHaveLength(1)
    expect(t.tools[0]).toMatchObject({ name: 'find_api', args: { q: 'orders' }, ms: 300, ok: true })
    expect(t.tools[0].resultSize).toBe(JSON.stringify({ results: [1, 2] }).length)
  })
  it('collects unique sources, results, answer and tokens', () => {
    expect(t.sources).toHaveLength(1)
    expect(t.results).toEqual([{ api_key: 'POST /orders', group: 'swagger_postman' }])
    expect(t.answer).toBe('Use POST /orders.')
    expect([t.inputTokens, t.outputTokens, t.noGoodMatch, t.error]).toEqual([1000, 200, false, null])
  })
  it('cost needs prices; tokens only otherwise', () => {
    expect(t.cost).toBeNull()
    expect(foldEvents(answer, { pricing: { in: 0.25, out: 2 } }).cost).toBeCloseTo(0.00065)
    expect(estimateCost(1, 1)).toBeNull()
    expect(formatCost(null)).toBe('cost unknown')
    expect(formatCost(0.0012)).toBe('$0.0012')
  })
  it('prices each model of done.usage.by_model at its own price, an unknown one at the answering model', () => {
    const pricing = { in: 0.25, out: 2, models: { 'openai/gpt-5-mini': { in: 0.25, out: 2 }, 'anthropic/claude-haiku-4.5': { in: 1, out: 5 } } }
    const usage = {
      input_tokens: 3_000_000, output_tokens: 1_000_000, by_model: [
        { use: 'chat', model: 'openai/gpt-5-mini', input_tokens: 1_000_000, output_tokens: 0 },
        { use: 'crag', model: 'jev/anthropic/claude-haiku-4.5', input_tokens: 1_000_000, output_tokens: 1_000_000 },
        { use: 'chat', model: null, input_tokens: 1_000_000, output_tokens: 0 },
      ],
    }
    const t = foldEvents([ev('done', { message_id: 'm', model: 'openai/gpt-5-mini', usage }, 5)], { pricing })
    expect(t.cost).toBeCloseTo(0.25 + 1 + 5 + 0.25)
    expect([t.inputTokens, t.outputTokens]).toEqual([3_000_000, 1_000_000])
  })
  it('flags no good match when a search found nothing', () => {
    const empty = foldEvents([ev('tool_call', { call_id: 'c', name: 'find_api', args: {} }, 0), ev('tool_result', { call_id: 'c', name: 'find_api', ok: true, result: {}, ms: 5 }, 10), ev('done', { message_id: 'm' }, 20)])
    expect(empty.noGoodMatch).toBe(true)
  })
  it('keeps the friendly error and does not flag no match', () => {
    const e = foldEvents([ev('error', { code: 'rate_limited', message: 'Busy', recoverable: true }, 5), ev('done', { message_id: 'm' }, 6)])
    expect(e.error).toBe('Busy')
    expect(e.noGoodMatch).toBe(false)
  })
})

describe('compareTraces', () => {
  const a = foldEvents(answer, { pricing: { in: 1, out: 1 } })
  const b = foldEvents([...answer.slice(0, 5), ev('source', { id: 'k2', title: 'pay.yaml', location: 'L1', snippet: '', score: 0.5 }, 1300), ev('done', { message_id: 'm', usage: { input_tokens: 500, output_tokens: 100 } }, 1500)], { pricing: { in: 1, out: 1 } })
  const c = compareTraces(a, b)
  it('names the lower value best per metric', () => {
    expect(c.rows.map((r) => [r.metric, r.best])).toEqual([['time', 'b'], ['tools', 'tie'], ['tokens', 'b'], ['cost', 'b']])
  })
  it('counts source overlap', () => {
    expect([c.shared, c.onlyA, c.onlyB]).toEqual([0, 1, 1])
    expect(c.overlap).toBe(0)
  })
  it('summarises the winners and skips unknown cost', () => {
    expect(bestSummary(c, 'Fast', 'Slow')).toEqual(['Fastest: Slow', 'Fewest tokens: Slow', 'Cheapest: Slow'])
    const noCost = compareTraces(foldEvents(answer), foldEvents(answer))
    expect(noCost.rows.find((r) => r.metric === 'cost')?.best).toBeNull()
  })
})

describe('pricingFromConfig', () => {
  it('reads chat prices from the config, null when unusable', () => {
    const prices = { chat_in: 0.25, chat_out: 2, judge_in: 1, judge_out: 1, unit: 'usd_per_1m_tokens', chat_model: 'm' }
    expect(pricingFromConfig({ prices })).toEqual({ in: 0.25, out: 2 })
    expect(foldEvents(answer, { pricing: pricingFromConfig({ prices }) }).cost).toBeCloseTo(0.00065)
    expect(pricingFromConfig({})).toBeNull()
    expect(pricingFromConfig(null)).toBeNull()
    expect(pricingFromConfig({ prices: { ...prices, unit: 'eur_per_token' } })).toBeNull()
  })
})

describe('answer check in the trace', () => {
  it('takes it from done.answer_check, null when absent', () => {
    expect(foldEvents(answer).check).toBeNull()
    const withCheck = [...answer.slice(0, -1), ev('done', { message_id: 'm', answer_check: { status: 'retried', attempts: 2, reasons: ['unknown_api'], ms: 2400 } }, 2000)]
    expect(foldEvents(withCheck).check).toEqual({ status: 'retried', attempts: 2, reasons: ['unknown_api'], ms: 2400 })
  })
  it('summarises attempts, reasons and extra time', () => {
    expect(checkSummary({ status: 'pass', attempts: 1, reasons: [], ms: 150 })).toBe('1 attempt')
    expect(checkSummary({ status: 'retried', attempts: 2, reasons: ['unknown_api'], ms: 2400 })).toBe('2 attempts, reasons: unknown_api, extra time 2.4 s')
  })
})

describe('prices from the model registry', () => {
  const cfg = {
    prices: { chat_in: 0.25, chat_out: 2, unit: 'usd_per_1m_tokens' },
    models: [{ id: 'openai/gpt-5-mini', price_in: 0.25, price_out: 2 }, { id: 'anthropic/claude-haiku-4.5', price_in: 1, price_out: 5 }],
  }
  it('prices by the model actually used, else the chat fields', () => {
    const p = pricingFromConfig(cfg)
    expect(priceFor(p, 'anthropic/claude-haiku-4.5')).toEqual({ in: 1, out: 5 })
    expect(priceFor(p, 'unknown/model')).toEqual({ in: 0.25, out: 2 })
    expect(priceFor(p, null)).toEqual({ in: 0.25, out: 2 })
    expect(estimateCost(1_000_000, 1_000_000, p, 'anthropic/claude-haiku-4.5')).toBeCloseTo(6)
  })
  it('works with the registry only, and unknown model without chat fields has no cost', () => {
    const p = pricingFromConfig({ models: cfg.models })
    expect(p).not.toHaveProperty('in')  // no NaN chat prices when only the registry exists
    expect(p).not.toHaveProperty('out')
    expect(priceFor(p, 'openai/gpt-5-mini')).toEqual({ in: 0.25, out: 2 })
    expect(priceFor(p, 'x')).toBeNull()
    expect(pricingFromConfig({})).toBeNull()
  })
})

describe('structured answer and progress in the trace', () => {
  const structured: AnswerData = { kind: 'how_to', headline: 'To create an order, send one request.', confidence: 'strong', numbered: true, items: [{ label: 'Create order', api_key: 'POST /orders', detail: 'Creates an order.', missing: false }], more_count: 0, warnings: [], not_covered: ['Refunds.'], choices: [], sources: ['docs'], feedback: false }
  it('keeps the answer event next to the streamed text', () => {
    const t = foldEvents([...answer.slice(0, 5), ev('answer', structured, 1400), ...answer.slice(5)])
    expect(t.structured).toEqual(structured)
    expect(t.answer).toBe('Use POST /orders.')
  })
  it('is null without an answer event', () => {
    expect(foldEvents(answer).structured).toBeNull()
  })
  it('words the status events like the user chat, once per step', () => {
    const t = foldEvents([
      ev('status', { stage: 'retrieving', step: 'understand', label: 'x' }, 0),
      ev('status', { stage: 'retrieving', step: 'understand', label: 'x' }, 100),
      ev('status', { stage: 'calling_tool', step: 'search', label: 'x' }, 200),
    ])
    expect(t.progress).toEqual(['Sending your question', 'Understanding your question', 'Searching the docs'])
  })
  it('gives the offline sample the same shape', () => {
    const mock = traceFromMock('plain', { chunks: [], tools: [], prompt_tokens: 1, output_tokens: 1, total_ms: 10, stages: [] }, null, structured)
    expect(mock.structured).toEqual(structured)
    expect(traceFromMock('plain', { chunks: [], tools: [], prompt_tokens: 1, output_tokens: 1, total_ms: 10, stages: [] }).structured).toBeNull()
  })
})
