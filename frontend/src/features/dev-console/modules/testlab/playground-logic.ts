import type { AnswerCheck, AnswerData, ChatEvent, Usage } from '../../../../api/types'
import { FIRST_LINE, pushProgress } from '../../../chat-page/progress-logic'
import type { DebugTrace } from '../../../../api/dev-types'
import type { Pricing } from '../../../../api/playground-api'
import { formatCost as formatUsd, formatMs } from '../../../../api/format'

/** Price of the model actually used when the registry knows it, else the chat price fields; null when neither is known. */
export function priceFor(pricing: Pricing | null | undefined, model?: string | null): { in: number; out: number } | null {
  if (!pricing) return null
  const m = model ? pricing.models?.[model.replace(/^jev\//, '')] : undefined
  if (m) return m
  const { in: i, out: o } = pricing
  return typeof i === 'number' && typeof o === 'number' && Number.isFinite(i) && Number.isFinite(o) ? { in: i, out: o } : null
}

/** A chat event with the time (ms since the question was sent) at which it arrived. */
export interface TimedEvent { event: ChatEvent; at: number }

export interface TraceStageItem { stage: string; label: string; ms: number }
export interface TraceToolItem { call_id: string; name: string; args: Record<string, unknown>; result: Record<string, unknown> | null; resultSize: number | null; ms: number | null; ok: boolean | null }
export interface TraceSourceItem { id: string; source: string; location: string; score: number }
export interface TraceResultItem { api_key: string; group: string }

export interface PlaygroundTrace {
  /** the streamed text of the answer (always kept; shown when there is no structured answer) */
  answer: string
  /** the `answer` event, the same shape the user chat renders; null when the backend sent none */
  structured: AnswerData | null
  /** the user chat's progress lines so far (same wording, same dedup), for the loading state */
  progress: string[]
  stages: TraceStageItem[]
  tools: TraceToolItem[]
  sources: TraceSourceItem[]
  results: TraceResultItem[]
  inputTokens: number
  outputTokens: number
  /** model that answered (`done.model`), null when the backend did not say */
  model: string | null
  /** USD, null when no prices are known */
  cost: number | null
  totalMs: number
  /** searched, but nothing usable came back */
  noGoodMatch: boolean
  /** friendly message of an `error` event */
  error: string | null
  done: boolean
  /** `done.answer_check`; null when the answer had none (simple RAG, older backend) */
  check: AnswerCheck | null
}

export function estimateCost(inputTokens: number, outputTokens: number, pricing?: Pricing | null, model?: string | null): number | null {
  const p = priceFor(pricing, model)
  if (!p) return null
  return (inputTokens * p.in + outputTokens * p.out) / 1_000_000
}

/** USD of a turn's `done.usage`: each `by_model` part at its own model's price (a part whose model is not known at
 * the answering `model`'s); from an older backend without `by_model`, the totals at `model`'s. Null when a price is unknown. */
function usageCost(usage: Usage | undefined, pricing?: Pricing | null, model?: string | null): number | null {
  const parts = usage?.by_model?.length ? usage.by_model : [{ model, input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0 }]
  let total = 0
  for (const p of parts) {
    const c = estimateCost(p.input_tokens, p.output_tokens, pricing, p.model ?? model)
    if (c === null) return null
    total += c
  }
  return total
}

/** Folds the events of one answer into a debug trace. `totalMs` is the arrival time of the last event unless given. */
export function foldEvents(events: TimedEvent[], opts: { pricing?: Pricing | null; totalMs?: number } = {}): PlaygroundTrace {
  const stages: Array<{ stage: string; label: string; start: number }> = []
  const tools = new Map<string, TraceToolItem>()
  const sources: TraceSourceItem[] = []
  const results: TraceResultItem[] = []
  let answer = ''
  let structured: AnswerData | null = null
  let progress = [FIRST_LINE]
  let usage: Usage | undefined
  let error: string | null = null
  let done = false
  let check: AnswerCheck | null = null
  let model: string | null = null
  let last = 0
  for (const { event, at } of events) {
    last = Math.max(last, at)
    switch (event.type) {
      case 'status': progress = pushProgress(progress, event); stages.push({ stage: event.data.stage, label: event.data.label, start: at }); break
      case 'tool_call': tools.set(event.data.call_id, { call_id: event.data.call_id, name: event.data.name, args: event.data.args, result: null, resultSize: null, ms: null, ok: null }); break
      case 'tool_result': {
        const prev = tools.get(event.data.call_id)
        tools.set(event.data.call_id, { call_id: event.data.call_id, name: event.data.name, args: prev?.args ?? {}, result: event.data.result, resultSize: JSON.stringify(event.data.result).length, ms: event.data.ms, ok: event.data.ok })
        break
      }
      case 'source': if (!sources.some((s) => s.id === event.data.id)) sources.push({ id: event.data.id, source: event.data.title, location: event.data.location, score: event.data.score }); break
      case 'result': results.push({ api_key: event.data.api_key, group: event.data.group }); break
      case 'answer': structured = event.data; break
      case 'token': answer += event.data.text; break
      case 'error': error = event.data.message; break
      case 'done': done = true; check = event.data.answer_check ?? null; usage = event.data.usage; model = event.data.model ?? null; break
    }
  }
  const totalMs = opts.totalMs ?? last
  const closed: TraceStageItem[] = stages.map((s, i) => ({ stage: s.stage, label: s.label, ms: Math.max(0, Math.round((stages[i + 1]?.start ?? totalMs) - s.start)) }))
  const searched = [...tools.values()].some((t) => t.ok !== null)
  return {
    answer, structured, progress, stages: closed, tools: [...tools.values()], sources, results,
    inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0, model,
    cost: usageCost(usage, opts.pricing, model), totalMs: Math.round(totalMs),
    noGoodMatch: !error && (results.length === 0 && sources.length === 0) && (searched || done),
    error, done, check,
  }
}

/** Offline fallback: turns a mock DebugTrace into the same shape. */
export function traceFromMock(answer: string, t: DebugTrace, pricing?: Pricing | null, structured?: AnswerData | null): PlaygroundTrace {
  return {
    answer, structured: structured ?? null, progress: [],
    stages: t.stages.map((s) => ({ stage: s.stage, label: s.stage.replace(/_/g, ' '), ms: s.ms })),
    tools: t.tools.map((x, i) => ({ call_id: `mock-${i}`, name: x.name, args: x.args, result: x.result, resultSize: JSON.stringify(x.result).length, ms: x.ms, ok: x.ok })),
    sources: t.chunks.map((c) => ({ id: c.id, source: c.source, location: c.location, score: c.score })),
    results: [], inputTokens: t.prompt_tokens, outputTokens: t.output_tokens, model: null,
    cost: estimateCost(t.prompt_tokens, t.output_tokens, pricing), totalMs: t.total_ms,
    noGoodMatch: t.chunks.length === 0, error: null, done: true,
    check: { status: 'pass', attempts: 1, reasons: [], ms: 180 }, // offline sample
  }
}

export function formatCost(cost: number | null): string {
  if (cost === null) return 'cost unknown'
  return cost === 0 ? '$0.0000' : formatUsd(cost)
}

export function sourceKey(s: TraceSourceItem): string { return `${s.source}#${s.location}` }

export type CompareMetric = 'time' | 'tools' | 'tokens' | 'cost'
export interface CompareRow { metric: CompareMetric; label: string; a: number | null; b: number | null; best: 'a' | 'b' | 'tie' | null }

export interface Comparison {
  rows: CompareRow[]
  /** sources found by both answers (source + location) */
  shared: number
  onlyA: number
  onlyB: number
  /** share of the union found by both, 0..1 (1 when neither found anything) */
  overlap: number
}

function pickBest(a: number | null, b: number | null): CompareRow['best'] {
  if (a === null || b === null) return null
  return a === b ? 'tie' : a < b ? 'a' : 'b'
}

/** Lower is better on every metric (time, tool calls, tokens, cost). */
export function compareTraces(a: PlaygroundTrace, b: PlaygroundTrace): Comparison {
  const ka = new Set(a.sources.map(sourceKey))
  const kb = new Set(b.sources.map(sourceKey))
  const shared = [...ka].filter((k) => kb.has(k)).length
  const union = new Set([...ka, ...kb]).size
  const tokens = (t: PlaygroundTrace) => t.inputTokens + t.outputTokens
  const row = (metric: CompareMetric, label: string, x: number | null, y: number | null): CompareRow => ({ metric, label, a: x, b: y, best: pickBest(x, y) })
  return {
    rows: [row('time', 'Time', a.totalMs, b.totalMs), row('tools', 'Tool calls', a.tools.length, b.tools.length), row('tokens', 'Tokens', tokens(a), tokens(b)), row('cost', 'Cost', a.cost, b.cost)],
    shared, onlyA: ka.size - shared, onlyB: kb.size - shared, overlap: union === 0 ? 1 : shared / union,
  }
}

/** One line naming the winner per metric, e.g. "Fastest: Fast. Fewest tokens: Fast." */
export function bestSummary(c: Comparison, nameA: string, nameB: string): string[] {
  const words: Record<CompareMetric, string> = { time: 'Fastest', tools: 'Fewest tool calls', tokens: 'Fewest tokens', cost: 'Cheapest' }
  return c.rows.filter((r) => r.best === 'a' || r.best === 'b').map((r) => `${words[r.metric]}: ${r.best === 'a' ? nameA : nameB}`)
}

/** "Passed on the first try", "Retried once (unknown_api)", "Partial after 2 attempts"; the one line the trace shows next to the status chip. */
export function checkSummary(c: AnswerCheck): string {
  const tries = `${c.attempts} attempt${c.attempts === 1 ? '' : 's'}`
  const why = c.reasons.length ? `, reasons: ${c.reasons.join(', ')}` : ''
  const extra = c.status === 'retried' || c.status === 'partial' ? `, extra time ${formatMs(c.ms)}` : ''
  return `${tries}${why}${extra}`
}
