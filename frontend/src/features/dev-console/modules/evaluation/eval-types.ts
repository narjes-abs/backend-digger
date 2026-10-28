import type { CheckStatus } from '../../../../api/analytics-types'

// Shapes of the Evaluation API (docs/evaluation-module.md). Metrics that could not run are null, never 0.

export type Answerer = 'simple_rag' | 'agent'
export type MetricGroup = 'retrieval' | 'ragas' | 'tools'
export type Status = 'good' | 'warn' | 'bad'
export type RunStatus = 'running' | 'done' | 'failed'

/** One expected tool call; `args` are partial, lenient checks (a string means "the called value contains it"). */
export interface ExpectedTool { name: string; args?: Record<string, unknown> }

export interface TestQuestion {
  id: string
  question: string
  expected_apis: string[]
  expected_sources?: string[]
  reference: string
  expected_tool: string | null
  /** [] = no tool expected, null/undefined = tools not checked */
  expected_tools?: ExpectedTool[] | null
  tags: string[]
}

export interface RunConfig {
  answerer: Answerer
  /** agent only: false = corrective RAG was off; missing/true = on (older runs) */
  crag?: boolean | null
  modes: string[]
  k: number
  fusion_weight?: number
  chat_model?: string
  chat_backup?: string
  chat_effort?: string
  judge_model?: string
  judge_backup?: string
  judge_effort?: string
  /** how the RAGAs metrics were judged; runs saved before the switch are 'ragas' */
  judge_mode?: JudgeMode | null
  groups: string[]
  /** the RAGAs metrics the run scored; null/absent = the four standard ones (semantic_similarity and factual_correctness are opt-in) */
  ragas_metrics?: string[] | null
  /** the pipeline profile the run used, with its values at run time */
  profile?: { id: string; name: string; values: Record<string, number | string | boolean> } | null
}

export type MetricMap = Record<string, number | null | undefined>

export interface RunSummary {
  retrieval?: MetricMap
  ragas?: MetricMap
  tools?: MetricMap
  status?: Record<string, Status | null | undefined>
  weakest?: string[]
  cost_usd?: number | null
  tokens?: { input: number; output: number } | null
  ms_avg?: number | null
  /** agent runs: share (0-100) of questions per answer-check result; null/absent when no question had a check */
  answer_check?: AnswerCheckRates | null
}

export interface AnswerCheckRates { pass_first_pct: number; retried_pct: number; partial_pct: number }
/** `done.answer_check` of one question (agent answerer); null for the simple RAG answerer */
export interface RowAnswerCheck { status: CheckStatus; attempts: number; reasons: string[] }

/** Runs without the field were made before structured answers and count as free text. */
export type AnswerFormat = 'structured-v1' | 'free-text' | (string & {})

export interface RetrievedChunk { id: string; source?: string; location?: string; api_key?: string; score?: number | null }

export interface ToolCall { name: string; args: Record<string, unknown> }
/** Agent runs only: the tools the agent called against the ones the test set expected. */
export interface RowTools { called: ToolCall[]; expected: ExpectedTool[] | null; over_call: number | null }

export interface RunRow {
  question_id: string
  question: string
  retrieved?: RetrievedChunk[]
  answer?: string | null
  metrics?: MetricMap
  judge_notes?: Record<string, string | null | undefined>
  tools?: RowTools | null
  answer_check?: RowAnswerCheck | null
  ms?: number | null
  error?: string | null
}

export interface EvalRun {
  run_id: string
  label: string
  started_at: string
  finished_at?: string | null
  status: RunStatus
  config: RunConfig
  summary?: RunSummary | null
  rows?: RunRow[]
  /** how the answers were written; absent = "free-text" (see answerFormatOf) */
  answer_format?: AnswerFormat
  /** progress while running (spec: GET /eval/runs/{id} gives done and total) */
  done?: number
  total?: number
  error?: string | null
  /** id or hash of the test set the run used, when the backend reports it */
  testset?: string | null
}

export interface NewRunBody {
  label?: string
  answerer: Answerer
  crag?: boolean
  answer_model?: string
  answer_backup?: string
  answer_effort?: string
  judge_model?: string
  judge_backup?: string
  judge_effort?: string
  judge_mode?: JudgeMode
  modes: string[]
  k: number
  fusion_weight?: number
  groups: string[]
  /** only when the choice is not the default four (a subset, or with the optional semantic_similarity / factual_correctness) */
  ragas_metrics?: string[]
  profile_id?: string
  /** spend cap in USD; the backend applies its default when left out */
  max_cost_usd?: number
}

export interface CompareMetric { group: string; name: string; a: number | null; b: number | null; delta: number | null; better: 'a' | 'b' | 'tie' | null }
export interface CompareFlip { question_id: string; metric: string; a: number | null; b: number | null }
export interface CompareResult { a: EvalRun; b: EvalRun; metrics: CompareMetric[]; flipped: CompareFlip[]; verdict: string; /** set when the runs answered different questions and retrieval/RAGAs were compared on the shared ones */ note?: string; /** true when the two runs used different answer formats */ format_mismatch?: boolean; formats?: { a: string; b: string } }

/** POST /eval/compare-many (docs: shapes of the multi-run compare). Scores are 0-1. */
export interface ManyRun {
  run_id: string; label: string; started_at: string; answer_model: string | null; judge_model: string | null; judge_mode?: string | null; answer_format: string
  testset: string | null; questions: number
  /** every value the run has (the API sends the shared ones in `metrics` and all of them in `own_metrics`; `compareMany` puts the full set here) */
  metrics: Record<string, number | null>
  own_metrics?: Record<string, number | null>
  overall: number | null
  passes: boolean; bad_metrics: string[]
  cost_per_question: number | null
}
export interface ManyWarning { kind: 'judge_differs' | 'judge_mode_differs' | 'testset_differs' | 'format_differs' | 'too_few_questions' | (string & {}); text: string }
export interface CompareManyResult { runs: ManyRun[]; shared_metrics: string[]; best_by_metric: Record<string, string>; winner: string | null; warnings: ManyWarning[] }

/** single: one judge call per question (default); ragas: stock RAGAs metrics (4 + 1 per chunk). */
export type JudgeMode = 'single' | 'ragas'
