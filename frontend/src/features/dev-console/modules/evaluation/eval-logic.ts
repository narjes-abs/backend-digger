import type { CompareFlip, CompareMetric, CompareResult, EvalRun, ExpectedTool, MetricGroup, MetricMap, RowTools, RunRow, RunSummary, Status, TestQuestion } from './eval-types'

// ---------- metrics and targets (docs/evaluation-module.md "Targets") ----------

/** `good`/`bad` are absent for a metric without a target (avg_calls); `lower` marks lower-is-better metrics. */
export interface MetricInfo { name: string; label: string; group: MetricGroup; good?: number; bad?: number; lower?: boolean; hint: string }

/** good: value >= good; bad: value < bad; warn in between. Faithfulness and the context metrics come from course 3.6.3; the rest are our call. */
export const METRICS: MetricInfo[] = [
  { name: 'hit_at_k', label: 'hit@k', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'share of questions where an expected API is in the top k' },
  { name: 'recall_at_k', label: 'recall@k', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'share of expected APIs found in the top k' },
  { name: 'mrr', label: 'MRR', group: 'retrieval', good: 0.8, bad: 0.6, hint: 'how high the first expected API ranks (1 = first)' },
  { name: 'context_precision', label: 'context precision', group: 'ragas', good: 0.8, bad: 0.7, hint: 'retrieved chunks that are useful (below 0.7: fix retrieval first)' },
  { name: 'context_recall', label: 'context recall', group: 'ragas', good: 0.8, bad: 0.7, hint: 'needed facts that were retrieved (below 0.7: fix retrieval first)' },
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
/** The four standard RAGAs metrics in the backend's canonical order: the default choice. */
export const RAGAS_METRICS = ['faithfulness', 'answer_relevancy', 'context_precision', 'context_recall'] as const
/** Opt-in Generation metrics that compare the answer with the reference answer; never part of the default choice. */
export const RAGAS_OPTIONAL = ['semantic_similarity', 'factual_correctness'] as const
/** Every choosable RAGAs metric, canonical order. */
export const RAGAS_ALL = [...RAGAS_METRICS, ...RAGAS_OPTIONAL] as const
/** True when the choice is exactly the default four. */
const isDefaultChoice = (chosen: readonly string[]): boolean => chosen.length === RAGAS_METRICS.length && RAGAS_METRICS.every((m) => chosen.includes(m))
export interface RagasChoice { groups: string[]; ragasMetrics: string[] }
/** Tick or untick the whole RAGAs group: ticking chooses all four metrics, unticking resets the choice to all four. */
export function toggleRagasGroup(c: RagasChoice): RagasChoice {
  const on = c.groups.includes('ragas')
  return { groups: on ? c.groups.filter((g) => g !== 'ragas') : [...c.groups, 'ragas'], ragasMetrics: [...RAGAS_METRICS] }
}
/** Tick or untick one RAGAs metric (canonical order kept). Ticking one adds the group; unticking the last one removes it. */
export function toggleRagasMetric(c: RagasChoice, name: string): RagasChoice {
  const has = c.ragasMetrics.includes(name)
  const chosen = RAGAS_ALL.filter((m) => (m === name ? !has : c.ragasMetrics.includes(m)))
  if (chosen.length === 0) return { groups: c.groups.filter((g) => g !== 'ragas'), ragasMetrics: [...RAGAS_METRICS] }
  return { groups: c.groups.includes('ragas') ? c.groups : [...c.groups, 'ragas'], ragasMetrics: chosen }
}
/** `ragas_metrics` of the new-run body: only when the group is ticked and the choice is not exactly the default four. */
export function ragasMetricsBody(groups: string[], chosen: string[]): { ragas_metrics?: string[] } {
  const subset = RAGAS_ALL.filter((m) => chosen.includes(m))
  return groups.includes('ragas') && subset.length > 0 && !isDefaultChoice(subset) ? { ragas_metrics: subset } : {}
}
/** "ragas (2 of 4)" when the choice is not the default four ("of 6" once an optional metric is among them), else the group id. */
export function groupSummaryLabel(id: string, chosen: string[]): string {
  if (id !== 'ragas' || isDefaultChoice(chosen)) return id
  const total = chosen.some((m) => (RAGAS_OPTIONAL as readonly string[]).includes(m)) ? RAGAS_ALL.length : RAGAS_METRICS.length
  return `ragas (${chosen.length} of ${total})`
}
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

/** Target text shown under a tile value. */
export function targetText(name: string): string {
  const info = metricInfo(name)
  if (info?.lower) return 'lower is better, no target'
  return info && info.good !== undefined && info.bad !== undefined ? `target ≥ ${info.good.toFixed(2)}, problem < ${info.bad.toFixed(2)}` : 'no target'
}

/** "0.83", or "–" for a metric that was not measured. */
export function formatMetric(v: number | null | undefined): string {
  return v === null || v === undefined || Number.isNaN(v) ? '–' : v.toFixed(2)
}

export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return '–'
  return usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
}
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '–'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}
export function formatTokens(t: { input: number; output: number } | null | undefined): string {
  return t ? `${t.input.toLocaleString('en-US')} in / ${t.output.toLocaleString('en-US')} out` : '–'
}

/** Metrics of a run summary as a flat list (value null when absent), grouped order. Backend status wins over our thresholds. */
export interface MetricValue { group: MetricGroup; name: string; value: number | null; status: Status | null }
export function runMetrics(summary: RunSummary | null | undefined): MetricValue[] {
  if (!summary) return []
  const out: MetricValue[] = []
  for (const g of GROUPS) {
    const map = summary[g.id] as MetricMap | undefined
    if (!map) continue
    const names = [...METRICS.filter((m) => m.group === g.id && !ROW_ONLY.has(m.name)).map((m) => m.name), ...Object.keys(map).filter((k) => !metricInfo(k))]
    for (const name of names) {
      if (!(name in map) && !metricInfo(name)) continue
      const raw = map[name]
      const value = raw === undefined || raw === null ? null : raw
      out.push({ group: g.id, name, value, status: value === null ? null : (summary.status?.[name] ?? metricStatus(name, value)) })
    }
  }
  return out
}

/** Only metrics of the groups the run had, so "not measured" appears just for real gaps (a group that ran but gave null). */
export function metricValue(summary: RunSummary | null | undefined, name: string): number | null {
  return runMetrics(summary).find((m) => m.name === name)?.value ?? null
}

// ---------- weakest questions ----------

export interface WeakQuestion { id: string; question: string; mean: number | null; worst: { name: string; value: number } | null }

function rowMean(row: RunRow): number | null {
  const v = Object.values(row.metrics ?? {}).filter((x): x is number => typeof x === 'number')
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null
}
function rowWorst(row: RunRow): { name: string; value: number } | null {
  let worst: { name: string; value: number } | null = null
  for (const [name, v] of Object.entries(row.metrics ?? {})) if (typeof v === 'number' && (!worst || v < worst.value)) worst = { name, value: v }
  return worst
}

/** The backend's `summary.weakest` ids when present; otherwise the rows with the lowest mean metric. Max n, a row with an error counts as weakest. */
export function weakestQuestions(run: Pick<EvalRun, 'summary' | 'rows'>, n = 5): WeakQuestion[] {
  const rows = run.rows ?? []
  const toWeak = (r: RunRow): WeakQuestion => ({ id: r.question_id, question: r.question, mean: rowMean(r), worst: rowWorst(r) })
  const ids = run.summary?.weakest
  if (ids && ids.length) {
    return ids.slice(0, n).map((id) => {
      const r = rows.find((x) => x.question_id === id)
      return r ? toWeak(r) : { id, question: id, mean: null, worst: null }
    })
  }
  const scored = rows.map(toWeak).filter((w) => w.mean !== null || rows.find((r) => r.question_id === w.id)?.error)
  scored.sort((a, b) => (a.mean ?? -1) - (b.mean ?? -1) || a.id.localeCompare(b.id))
  return scored.filter((w) => (w.mean ?? 0) < 1).slice(0, n)
}

/** Metric names present in the rows of a run, in METRICS order then others. */
export function rowMetricNames(rows: RunRow[]): string[] {
  const seen = new Set<string>()
  for (const r of rows) for (const k of Object.keys(r.metrics ?? {})) seen.add(k)
  const known = METRICS.map((m) => m.name).filter((k) => seen.has(k))
  return [...known, ...[...seen].filter((k) => !metricInfo(k)).sort()]
}

// ---------- compare ----------

const EPS = 0.005
export type Direction = 'good' | 'bad' | 'tie'

/** Colour direction of a delta (b minus a): every quality metric is higher-is-better; cost and time are lower-is-better. */
export function deltaDirection(delta: number | null | undefined, lowerIsBetter = false): Direction {
  if (delta === null || delta === undefined || Math.abs(delta) < EPS) return 'tie'
  return (delta > 0) !== lowerIsBetter ? 'good' : 'bad'
}

/** "+0.12", "-0.05", "0.00", "–". */
export function formatDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined || Number.isNaN(delta)) return '–'
  if (Math.abs(delta) < EPS) return '0.00'
  return `${delta > 0 ? '+' : '-'}${Math.abs(delta).toFixed(2)}`
}

/** Delta computed from the two values (null when either is missing). */
export function deltaOf(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : b - a
}

export type Winner = 'a' | 'b' | 'tie'
export function winnerOf(m: Pick<CompareMetric, 'a' | 'b' | 'delta' | 'better'>): Winner | null {
  if (m.better) return m.better
  const d = m.delta ?? deltaOf(m.a, m.b)
  if (d === null) return null
  return Math.abs(d) < EPS ? 'tie' : d > 0 ? 'b' : 'a'
}
export function winnerLabel(w: Winner | null, a: string, b: string): string {
  return w === 'a' ? `${a} wins` : w === 'b' ? `${b} wins` : w === 'tie' ? 'tie' : 'not comparable'
}

/** Metrics by group in group order (unknown groups last). */
export function groupCompare(metrics: CompareMetric[]): Array<{ group: string; metrics: CompareMetric[] }> {
  const order = GROUPS.map((g) => g.id as string)
  const groups = [...new Set(metrics.map((m) => m.group))].sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99))
  return groups.map((group) => ({ group, metrics: metrics.filter((m) => m.group === group) }))
}

/** Backend verdict when given, otherwise a count of wins. */
export function verdictLine(metrics: CompareMetric[], labelA: string, labelB: string, backend?: string | null): string {
  if (backend && backend.trim()) return backend.trim()
  const wins = { a: 0, b: 0, tie: 0 }
  for (const m of metrics) { const w = winnerOf(m); if (w) wins[w] += 1 }
  if (wins.a + wins.b + wins.tie === 0) return 'No metric could be compared.'
  if (wins.a === wins.b) return `${labelA} and ${labelB} are level: ${wins.a} wins each, ${wins.tie} tied.`
  const [best, n, other] = wins.a > wins.b ? [labelA, wins.a, wins.b] : [labelB, wins.b, wins.a]
  return `${best} is better on ${n} of ${n + other + wins.tie} metrics.`
}

export interface FlipText { id: string; metric: string; text: string; direction: Direction }
/** "faithfulness: 0.60 → 0.90 (improved)"; direction says whether B improved on A. */
export function formatFlipped(f: CompareFlip, questions?: Record<string, string>): FlipText {
  const d = deltaOf(f.a, f.b)
  const direction = deltaDirection(d)
  const word = d === null ? 'not comparable' : direction === 'good' ? 'improved' : direction === 'bad' ? 'got worse' : 'unchanged'
  return {
    id: f.question_id, metric: f.metric, direction,
    text: `${questions?.[f.question_id] ?? f.question_id} - ${metricLabel(f.metric)}: ${formatMetric(f.a)} → ${formatMetric(f.b)} (${word})`,
  }
}

// ---------- trends (Reports → Quality) ----------

export const TREND_METRICS = ['hit_at_k', 'faithfulness', 'answer_relevancy', 'context_precision', 'context_recall'] as const

export interface TrendPoint { run_id: string; label: string; value: number | null }
/** Finished runs oldest first, one point per run (null when the metric was not measured). */
export function trendPoints(runs: EvalRun[], metric: string): TrendPoint[] {
  return [...runs].filter((r) => r.status === 'done').sort((a, b) => a.started_at.localeCompare(b.started_at))
    .map((r) => ({ run_id: r.run_id, label: r.label || r.run_id, value: metricValue(r.summary, metric) }))
}
/** Index of the best point (highest value; the latest wins a tie), -1 when none was measured. */
export function bestIndex(points: TrendPoint[]): number {
  let best = -1
  points.forEach((p, i) => { if (p.value !== null && (best === -1 || p.value >= (points[best].value as number))) best = i })
  return best
}
export function trendBriefing(runs: EvalRun[]): string {
  const done = runs.filter((r) => r.status === 'done')
  if (done.length === 0) return 'No finished evaluation runs yet.'
  const pts = trendPoints(done, 'faithfulness')
  const bi = bestIndex(pts)
  const f = bi >= 0 ? `Best faithfulness ${formatMetric(pts[bi].value)} in "${pts[bi].label}".` : 'Faithfulness has not been measured yet.'
  return `${done.length} finished run${done.length === 1 ? '' : 's'}. ${f}`
}

// ---------- runs list ----------

/** `agent` runs are with or without corrective RAG; runs saved before the switch had it on. */
export function answererLabel(answerer: string, crag?: boolean | null): string {
  return answerer === 'agent' ? (crag === false ? 'agent (no CRAG)' : 'agent + CRAG') : answerer
}
export function configChips(run: Pick<EvalRun, 'config'>): string[] {
  const c = run.config
  return [...(c.profile ? [`profile ${c.profile.name}`] : []), answererLabel(c.answerer, c.crag), ...c.modes, `k=${c.k}`, ...c.groups, ...(c.groups.includes('ragas') && c.ragas_metrics && c.ragas_metrics.length > 0 && !isDefaultChoice(c.ragas_metrics) ? [`${c.ragas_metrics.length} of ${c.ragas_metrics.some((m) => (RAGAS_OPTIONAL as readonly string[]).includes(m)) ? RAGAS_ALL.length : RAGAS_METRICS.length} RAGAs metrics`] : []), ...(c.judge_mode === 'ragas' ? ['stock RAGAs'] : c.judge_mode === 'single' && c.groups.includes('ragas') ? ['custom judge'] : [])]
}
/** Progress 0..1 of a running run. */
export function progressOf(run: Pick<EvalRun, 'done' | 'total'>): number {
  return run.total ? Math.min(1, Math.max(0, (run.done ?? 0) / run.total)) : 0
}
/** Key metrics for the list: one per group at most. */
export function keyMetrics(run: Pick<EvalRun, 'summary'>): MetricValue[] {
  const all = runMetrics(run.summary)
  return ['hit_at_k', 'faithfulness'].map((n) => all.find((m) => m.name === n)).filter((m): m is MetricValue => !!m)
}
/** The two latest finished runs as [A (older), B (newer)]. */
export function defaultPair(runs: EvalRun[]): [string, string] | null {
  const done = [...runs].filter((r) => r.status === 'done').sort((a, b) => b.started_at.localeCompare(a.started_at))
  return done.length >= 2 ? [done[1].run_id, done[0].run_id] : null
}

/** `latest` / `previous` in a URL: the newest / second-newest finished run (by start time). Any other id is returned as it is; undefined when no such run exists yet. */
export function resolveRunAlias(value: string | null | undefined, runs: Pick<EvalRun, 'run_id' | 'status' | 'started_at'>[]): string | undefined {
  if (!value) return undefined
  if (value !== 'latest' && value !== 'previous') return value
  const done = runs.filter((r) => r.status === 'done').sort((a, b) => b.started_at.localeCompare(a.started_at))
  return done[value === 'latest' ? 0 : 1]?.run_id
}

/** One line of the cost hint: what is called, how many per question, and who does it (free = code, no model). */
export interface CostPart { title: string; per: string; who: string; total?: string; model?: string }

/** Rough cost before starting: one line per call type. Counts only, no prices (they change). */
export function costParts(questions: number, groups: string[], modes: number, answerer = 'simple_rag', opts: { answer?: string; judge?: string; cragModel?: string; judgeMode?: 'single' | 'ragas'; crag?: boolean; k?: number; ragasMetrics?: readonly string[] } = {}): CostPart[] {
  const llm = (m?: string) => `LLM ${m ?? ''}`.trim()
  const parts: CostPart[] = []
  if (answerer === 'agent') {
    parts.push({ title: 'Query split', per: 'up to 1 (6+ word questions)', who: llm(opts.answer), total: `up to ${questions} calls` })
    parts.push({ title: 'Tool pick', per: '1 (one reply names all tools)', who: llm(opts.answer), total: `${questions} calls` })
    parts.push({ title: 'Answer', per: '1', who: llm(opts.answer), total: `${questions} calls` })
    parts.push({ title: 'Tool calls (search, lookups)', per: '1 to 4 (in parallel)', who: 'free (code)', total: `${questions} to ${questions * 4} calls` })
    if (opts.crag !== false) parts.push({ title: 'CRAG retry', per: '0 to 1, only when the answer check fails', who: 'LLM CRAG model' })
  } else {
    if (groups.includes('retrieval')) parts.push({ title: 'Search', per: String(Math.max(1, modes)), who: 'free (code)', total: `${questions * Math.max(1, modes)} searches` })
    if (groups.includes('ragas')) parts.push({ title: 'Answer', per: '1', who: llm(opts.answer), total: `${questions} calls` })
  }
  if (groups.includes('ragas')) {
    const k = Math.max(1, opts.k ?? 8)
    const chosen = RAGAS_ALL.filter((m) => (opts.ragasMetrics ? opts.ragasMetrics.includes(m) : (RAGAS_METRICS as readonly string[]).includes(m)))
    const judged = chosen.filter((m) => m !== 'semantic_similarity') // semantic similarity compares two embeddings: no judge call
    if (chosen.length === 0) { /* nothing to judge: no calls */ }
    else if (judged.length === 0) parts.push({ title: 'RAGAs judging', per: '0 (embeddings only)', who: 'embeddings', total: `${questions * 2} embeddings` })
    else if (opts.judgeMode !== 'ragas') parts.push({ title: 'RAGAs judging', per: '1', who: llm(opts.judge), total: `~${questions} judge calls` })
    else {
      const calls: Array<[string, string, number]> = [['faithfulness', 'faithfulness', 2], ['answer_relevancy', 'relevancy', 1], ['context_recall', 'recall', 1], ['context_precision', 'precision', k], ['factual_correctness', 'factual', 4]]
      const used = calls.filter(([m]) => chosen.includes(m as (typeof RAGAS_ALL)[number]))
      const per = used.reduce((s, c) => s + c[2], 0)
      const detail = used.map(([, label, n]) => `${label} ${n}`).join(', ')
      parts.push({ title: 'RAGAs judging', per: `${per} (${detail})`, who: llm(opts.judge), total: `~${questions * per} judge calls` })
    }
  }
  if (groups.includes('tools')) parts.push({ title: 'Tool check', per: '1', who: 'free (code)' })
  return parts.map((p) => (p.who.startsWith('LLM') ? { ...p, model: (p.title === 'RAGAs judging' ? opts.judge : p.title === 'CRAG retry' ? opts.cragModel : opts.answer) || NO_MODEL } : p))
}

/** Key for a job whose model is not known on this form (it comes from the profile). */
export const NO_MODEL = 'from the profile'

/** Chart colours for LLMs; the green one is kept for work done in code. */
const LLM_SLOTS = [1, 2, 4, 5, 6]
export const FREE_COLOR = 'var(--ok)'

/** One colour per LLM, in order of first use, from the chart palette: the same colour marks that LLM everywhere in the form. */
export function llmColors(models: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of models) if (!(m in out)) out[m] = `var(--chart-${LLM_SLOTS[Object.keys(out).length % LLM_SLOTS.length]})`
  return out
}

/** The cost hint as one sentence (tests, tooltips). */
export function costHint(questions: number, groups: string[], modes: number, answerer = 'simple_rag', opts: { answer?: string; judge?: string; judgeMode?: 'single' | 'ragas'; crag?: boolean; k?: number; ragasMetrics?: readonly string[] } = {}): string {
  if (questions === 0) return 'The test set is empty.'
  const parts = costParts(questions, groups, modes, answerer, opts)
  return parts.length ? `${questions} questions. ${parts.map((p) => `${p.title}: ${p.per} per question, ${p.who}${p.total ? `, ${p.total}` : ''}`).join('; ')}.` : 'Pick at least one group.'
}

/** One LLM job of a run and the model that does it. */
export interface LlmRole { job: string; model: string; effort?: string }

/** Which LLM does what in a run, for the outline next to the form: nothing for the jobs the run does not have. */
export function llmRoles(o: {
  answerer: string; crag: boolean; ragas: boolean
  answer: { model: string; effort?: string }; judge: { model: string; effort?: string }; cragModel?: { model: string; effort?: string }
}): LlmRole[] {
  const out: LlmRole[] = []
  if (o.answerer === 'agent') {
    out.push({ job: 'Splits and rewrites the question', ...o.answer })
    out.push({ job: 'Picks the tools (one reply)', ...o.answer })
    out.push({ job: 'Writes the answer from all tool results', ...o.answer })
    if (o.crag) out.push({ job: 'Corrective RAG: rewrites the search queries and the answer when the check fails', ...(o.cragModel ?? { model: '' }) })
  } else if (o.answerer === 'simple_rag' && o.ragas) {
    out.push({ job: 'Writes the answer from the chunks', ...o.answer })
  }
  if (o.ragas) out.push({ job: 'Judges the answers (RAGAs)', ...o.judge })
  return out
}

// ---------- test set editing ----------

/** `tools` is the editable JSON of `expected_tools`: empty = not checked, `[]` = no tool expected. */
export interface FormQuestion { id: string; question: string; apis: string; sources: string; reference: string; tags: string; expected_tool: string | null; tools: string }
const splitList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
export const toolsToText = (t: ExpectedTool[] | null | undefined): string => (t === null || t === undefined ? '' : JSON.stringify(t, null, 2))

/** Parse the tools editor text. Blank = not checked (null); otherwise a JSON list of {name, args?}. Returns an error text for bad input. */
export function parseToolsText(text: string): { value: ExpectedTool[] | null } | { error: string } {
  if (!text.trim()) return { value: null }
  let data: unknown
  try { data = JSON.parse(text) } catch { return { error: 'expected tools: not valid JSON' } }
  if (!Array.isArray(data)) return { error: 'expected tools: must be a list, e.g. [{"name": "find_api"}]' }
  for (const [i, t] of data.entries()) {
    const o = t as { name?: unknown; args?: unknown } | null
    if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !o.name.trim()) return { error: `expected tools: item ${i + 1} needs a "name"` }
    if (o.args !== undefined && (typeof o.args !== 'object' || o.args === null || Array.isArray(o.args))) return { error: `expected tools: "args" of item ${i + 1} must be an object` }
  }
  return { value: data as ExpectedTool[] }
}

/** Short cell text: "no tool", "not checked", or "find_api(method_or_path), who_owns". */
export function toolsSummary(t: ExpectedTool[] | null | undefined): string {
  if (t === null || t === undefined) return 'not checked'
  if (t.length === 0) return 'no tool'
  return t.map((x) => { const keys = Object.keys(x.args ?? {}); return keys.length ? `${x.name}(${keys.join(', ')})` : x.name }).join(', ')
}

/** One line per call for the run detail: `find_api({"method_or_path":"POST /v2/x"})`. */
export function formatCalls(calls: Array<{ name: string; args?: Record<string, unknown> }>): string[] {
  return calls.map((c) => `${c.name}(${c.args && Object.keys(c.args).length ? JSON.stringify(c.args) : ''})`)
}

/** Verdict text of a row's tools: "correct", "wrong tool", "called a tool, none expected", or null when the case did not check tools. */
export function toolsVerdict(t: RowTools | null | undefined): string | null {
  if (!t || t.expected === null) return null
  const called = new Set(t.called.map((c) => c.name))
  const want = new Set(t.expected.map((e) => e.name))
  const same = called.size === want.size && [...called].every((n) => want.has(n))
  if (same) return t.over_call ? `right tools, ${t.over_call} extra call${t.over_call === 1 ? '' : 's'}` : 'right tools'
  if (want.size === 0) return 'called a tool, none expected'
  return called.size === 0 ? 'no tool called, one expected' : 'wrong tools'
}

export const toForm = (q: TestQuestion): FormQuestion => ({ id: q.id, question: q.question, apis: q.expected_apis.join(', '), sources: (q.expected_sources ?? []).join(', '), reference: q.reference ?? '', tags: (q.tags ?? []).join(', '), expected_tool: q.expected_tool ?? null, tools: toolsToText(q.expected_tools) })
export const fromForm = (f: FormQuestion): TestQuestion => {
  const parsed = parseToolsText(f.tools)
  return { id: f.id.trim(), question: f.question.trim(), expected_apis: splitList(f.apis), expected_sources: splitList(f.sources), reference: f.reference.trim(), expected_tool: f.expected_tool, expected_tools: 'value' in parsed ? parsed.value : null, tags: splitList(f.tags) }
}

/** One message per problem, keyed by row index; empty map = valid. */
export function validateTestset(rows: FormQuestion[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  const add = (i: number, m: string) => out.set(i, [...(out.get(i) ?? []), m])
  const counts = new Map<string, number>()
  rows.forEach((r) => counts.set(r.id.trim(), (counts.get(r.id.trim()) ?? 0) + 1))
  rows.forEach((r, i) => {
    if (!r.id.trim()) add(i, 'id is required')
    else if ((counts.get(r.id.trim()) ?? 0) > 1) add(i, 'id must be unique')
    if (!r.question.trim()) add(i, 'question is required')
    const t = parseToolsText(r.tools)
    if ('error' in t) add(i, t.error)
  })
  return out
}

export function nextId(rows: Array<{ id: string }>): string {
  let n = rows.length + 1
  while (rows.some((r) => r.id === `q${n}`)) n += 1
  return `q${n}`
}

function toolsOf(v: unknown, i: number): ExpectedTool[] {
  const r = parseToolsText(JSON.stringify(v))
  if ('error' in r) throw new Error(`Item ${i + 1}: ${r.error}`)
  return r.value ?? []
}

/** Parse imported JSON: a list, or {questions: [...]}. Throws a readable Error on bad input. */
export function parseTestsetJson(text: string): TestQuestion[] {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('This is not valid JSON.') }
  const list = Array.isArray(data) ? data : (data as { questions?: unknown } | null)?.questions
  if (!Array.isArray(list)) throw new Error('Expected a list of questions.')
  return list.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`Item ${i + 1} is not an object.`)
    const o = raw as Record<string, unknown>
    if (typeof o.question !== 'string' || !o.question.trim()) throw new Error(`Item ${i + 1} has no question.`)
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    return {
      id: typeof o.id === 'string' && o.id.trim() ? o.id : `q${i + 1}`,
      question: o.question,
      expected_apis: strs(o.expected_apis),
      expected_sources: strs(o.expected_sources),
      reference: typeof o.reference === 'string' ? o.reference : '',
      expected_tool: typeof o.expected_tool === 'string' ? o.expected_tool : null,
      expected_tools: o.expected_tools === null || o.expected_tools === undefined ? null : toolsOf(o.expected_tools, i),
      tags: strs(o.tags),
    }
  })
}
export const exportTestsetJson = (rows: TestQuestion[]): string => JSON.stringify(rows, null, 2)

// ---------- answer check and answer format ----------

/** The answer format of a run: the field on the run, or in its config or summary; runs without it are "free-text". */
export function answerFormatOf(run: Pick<EvalRun, 'answer_format'> & { config?: unknown; summary?: unknown }): string {
  const nested = (o: unknown) => (o && typeof (o as { answer_format?: unknown }).answer_format === 'string' ? (o as { answer_format: string }).answer_format : undefined)
  return run.answer_format ?? nested(run.config) ?? nested(run.summary) ?? 'free-text'
}

/** The warning for a Compare result whose runs used different answer formats; null when they match. */
export function formatMismatchText(r: Pick<CompareResult, 'a' | 'b' | 'format_mismatch' | 'formats'>): string | null {
  const a = r.formats?.a ?? answerFormatOf(r.a)
  const b = r.formats?.b ?? answerFormatOf(r.b)
  const mismatch = r.format_mismatch ?? a !== b
  return mismatch ? `These runs used different answer formats (${a} vs ${b}); scores are not like-for-like.` : null
}

/** The three answer-check rates of a run summary as "82.0%" strings, or null when no question had a check. */
export function checkRates(s: RunSummary | null | undefined): Array<{ id: 'pass_first' | 'retried' | 'partial'; label: string; value: string }> | null {
  const c = s?.answer_check
  if (!c) return null
  const f = (n: number) => `${n.toFixed(1)}%`
  return [
    { id: 'pass_first', label: 'Passed first try', value: f(c.pass_first_pct) },
    { id: 'retried', label: 'Needed a retry', value: f(c.retried_pct) },
    { id: 'partial', label: 'Partial answers', value: f(c.partial_pct) },
  ]
}

/** Search params with the pair `a`/`b` set and every other param (e.g. `tab=compare`) kept. */
export function withPair(prev: URLSearchParams, a: string, b: string): URLSearchParams {
  const next = new URLSearchParams(prev)
  next.set('a', a)
  next.set('b', b)
  return next
}

// ---------- Compare tab: titles and "Use this config" ----------

export const COMPARE_TAB_LABEL = 'Compare'
export const MANY_TITLE = 'Compare runs · find the winner (2 to 20 runs)'
export const PAIR_TITLE = 'Compare two runs in detail (A and B)'
/** Heading of the run picker: how many finished runs the chosen test set has. */
export const savedRunsLabel = (n: number): string => `Saved runs (${n}), newest first`

const MODE_SETTING = { semantic: 'mode_semantic', keyword: 'mode_keyword', hybrid: 'mode_hybrid' } as const
export type SettingVal = number | string | boolean

/**
 * The profile values a run's stored config stands for (only the keys the run decides).
 * `base` is the profile they are laid over: attempts are raised to 2 for corrective RAG unless it already retries.
 */
export function valuesFromRunConfig(config: Pick<EvalRun['config'], 'answerer' | 'crag' | 'modes' | 'k' | 'fusion_weight'>, base: Record<string, SettingVal> = {}): Record<string, SettingVal> {
  const out: Record<string, SettingVal> = {}
  if (config.modes.length > 0) {
    for (const [m, key] of Object.entries(MODE_SETTING)) out[key] = config.modes.includes(m)
    out.retrieval_default_mode = config.modes[0]
  }
  out.retrieval_k = config.k
  if (typeof config.fusion_weight === 'number') out.fusion_weight = config.fusion_weight
  if (config.answerer === 'agent') {
    if (config.crag === false) { out.crag_drop_weak = false; out.answer_max_attempts = 1 }
    else { out.crag_drop_weak = true; out.answer_max_attempts = Number(base.answer_max_attempts) > 1 ? Number(base.answer_max_attempts) : 2 }
  }
  return out
}

export interface SettingChange { key: string; label: string; from: SettingVal | undefined; to: SettingVal }
/** The keys of `next` whose value differs from `base`, as "label: old → new" rows. */
export function profileChanges(base: Record<string, SettingVal>, next: Record<string, SettingVal>, labels: Map<string, string> = new Map()): SettingChange[] {
  return Object.keys(next).filter((k) => base[k] !== next[k]).map((k) => ({ key: k, label: labels.get(k) ?? k, from: base[k], to: next[k] }))
}
export const showVal = (v: SettingVal | undefined): string => (typeof v === 'boolean' ? (v ? 'on' : 'off') : v === undefined || v === '' ? '(not set)' : String(v))
export const changeText = (c: SettingChange): string => `${c.label}: ${showVal(c.from)} → ${showVal(c.to)}`
export const winnerProfileName = (runName: string): string => `${runName} (winner)`
