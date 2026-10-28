// Shapes from docs/contract.md (v1) plus the additive chat-page fields in docs/design-chat-page.md section 9.
// Shared by every part of the UI. Change only by adding fields.

export interface ChatRequest {
  session_id: string
  message: string
  /** id of the selected result; the answer focuses on it but keeps all results in context */
  focus_id?: string
  /** pipeline profile (default: the active one) */
  profile_id?: string
}

/** Open string: known kinds have a registry entry, unknown kinds get a neutral fallback. */
export type SourceGroup = 'swagger_postman' | 'git_scrape' | 'docs' | 'suggested' | (string & {})

export interface Evidence {
  kind: 'chunk' | 'spec' | 'code'
  source: string
  location: string
  snippet: string
}

export interface Suggestion {
  enough_info: boolean
  why: string
  /** ids of existing results the suggested API would sit next to */
  near: string[]
}

export interface HeaderSpec {
  name: string
  required: boolean
  example?: string
  note?: string
}

export interface FieldSpec {
  name: string
  type: string
  required: boolean
  note?: string
}

export interface RequestSpec {
  headers: HeaderSpec[]
  query?: FieldSpec[]
  body?: {
    content_type: string
    fields?: FieldSpec[]
    /** example body, shown as formatted JSON when it is an object */
    example?: unknown
  }
}

export interface ResponseSpec {
  status: number
  description: string
  example?: unknown
}

export interface ResultData {
  id: string
  /** same API found in two sources = two results sharing this key, e.g. "POST /orders" */
  api_key: string
  group: SourceGroup
  method: string
  path: string
  title: string
  score: number
  match_reason: string
  team?: string
  status: 'active' | 'deprecated'
  platforms: Array<'web' | 'mobile'>
  last_updated?: string
  conflict?: string
  evidence: Evidence[]
  suggestion?: Suggestion
  /** missing = not documented in this source; for a suggested API it is the proposed shape */
  request?: RequestSpec
  responses?: ResponseSpec[]
}

export interface StatusData {
  stage: 'retrieving' | 'thinking' | 'calling_tool' | 'writing'
  label: string
  /** stable step id; the chat page words it for users (see chat-page/progress-logic.ts) */
  step?: StatusStep
}

export type StatusStep =
  | 'understand' | 'rephrase' | 'search' | 'lookup' | 'owner' | 'gaps' | 'compare' | 'check' | 'recheck' | 'write'

export interface SourceData {
  id: string
  title: string
  location: string
  snippet: string
  score: number
}

export interface ToolCallData {
  call_id: string
  name: string
  args: Record<string, unknown>
}

export interface ToolResultData {
  call_id: string
  name: string
  ok: boolean
  result: Record<string, unknown>
  ms: number
}

export interface TokenData {
  text: string
}

export interface ErrorData {
  code: string
  message: string
  recoverable: boolean
}

export interface Coverage {
  source: string
  indexed_at: string
}

export interface AnswerItem {
  label: string
  /** e.g. "POST /v2/checkout"; absent when the item names no API */
  api_key?: string
  detail: string
  /** true = the API does not exist yet */
  missing: boolean
  replaced_by?: string
  /** id of the matching result; set = the item can select it on the map */
  result_id?: string
  status?: 'active' | 'deprecated'
}

/** The structured answer (`answer` event); the text of the same answer still streams as `token`s. */
export interface AnswerData {
  kind: 'search' | 'how_to' | 'question' | 'clarify' | 'unrelated' | 'no_answer'
  headline: string
  /** weak = only weak matches */
  confidence: 'strong' | 'weak'
  numbered: boolean
  items: AnswerItem[]
  /** items cut by the 5-item cap, shown as "+N more on the map" */
  more_count: number
  warnings: string[]
  not_covered: string[]
  /** only for kind = clarify */
  choices: string[]
  /** source group keys; the UI turns them into labels */
  sources: string[]
  /** show the thumbs buttons */
  feedback: boolean
}

export interface AnswerCheck {
  status: 'pass' | 'retried' | 'partial' | 'skipped'
  attempts: number
  reasons: string[]
  ms: number
}

export interface FeedbackRequest {
  session_id: string
  message_id: string
  rating: 'up' | 'down'
  comment?: string
}

/** Tokens one model spent in one LLM use of the turn (`use`: chat, crag, jev, ...); `model` null = not known. */
export interface ModelUsage {
  use: string
  model?: string | null
  input_tokens: number
  output_tokens: number
}

export interface Usage {
  input_tokens: number
  output_tokens: number
  /** the totals split by the model that answered each call; absent on older backends (price the totals at `model`) */
  by_model?: ModelUsage[]
}

export interface DoneData {
  message_id: string
  answer_check?: AnswerCheck
  usage?: Usage
  /** model id that actually answered (the backup after a fallback); absent on older backends */
  model?: string
  follow_ups?: string[]
  coverage?: Coverage[]
}

interface Envelope<T extends string, D> {
  v: 1
  session_id: string
  seq: number
  type: T
  data: D
}

export type ChatEvent =
  | Envelope<'status', StatusData>
  | Envelope<'source', SourceData>
  | Envelope<'tool_call', ToolCallData>
  | Envelope<'tool_result', ToolResultData>
  | Envelope<'result', ResultData>
  | Envelope<'answer', AnswerData>
  | Envelope<'token', TokenData>
  | Envelope<'error', ErrorData>
  | Envelope<'done', DoneData>

/** Mock scenario file in mocks/conversations/<name>.json */
export interface Scenario {
  name: 'normal' | 'many' | 'suggest' | 'nothing'
  question: string
  events: ChatEvent[]
  /** canned answer events for any focused follow-up question */
  focused_reply: ChatEvent[]
}

/** The one client the UI talks to; mock and real implement the same interface. */
export interface ChatClient {
  /** `signal` stops the stream (the caller left the page); the mock ignores it. */
  send(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatEvent>
  /** thumbs up / down on one answer (POST /feedback) */
  sendFeedback(request: FeedbackRequest): Promise<{ ok: boolean }>
}
