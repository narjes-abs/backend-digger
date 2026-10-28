// Shapes of all developer-console data (docs/design-dev-console.md sections 4 and 5).
// Mock JSON in mocks/dev/*.json uses exactly these shapes. Change only by adding fields.

import type { AnswerData } from './types'

export type SliceId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6'
export type ModuleId = 'overview' | 'ingest' | 'pipeline' | 'testlab' | 'evaluation' | 'logs' | 'diagrams'
export type LogArea = 'ingest' | 'retrieval' | 'agent' | 'api' | 'guards'
export const LOG_AREAS: LogArea[] = ['ingest', 'retrieval', 'agent', 'api', 'guards']
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
/** A module id as a link target. The backend still sends 'reports' (now the Overview tabs) in briefing lines and KPI links. */
export type LinkModule = ModuleId | 'reports' | 'vectors'
export type TimeRange = '24h' | '7d' | '30d'

/** Colour slot for charts and tags: series 1-6 or a status colour. Resolved to tokens by the charts kit. */
export type Tone = 1 | 2 | 3 | 4 | 5 | 6 | 'ok' | 'warn' | 'bad' | 'muted'

// ---------- shared ----------

/** Points to a place in a raw log file; every chart and briefing line carries one. */
/** Errors report (shown in Logs): how often the backup model took over. */
export interface FallbackSummary {
  count: number
  by_use: Array<{ use: string; count: number }>
  last_log: LogRef | null
}

export interface LogRef {
  area: LogArea
  /** 1-based line to jump to */
  line?: number
  /** a whole ingest run (batch): the viewer jumps to the run's first line */
  run_id?: string
  /** ISO time range shown in the viewer */
  from?: string
  to?: string
}

export interface BriefingLine {
  text: string
  /** module (and optional sub path, e.g. "ingest") that fixes it */
  module?: LinkModule
  log?: LogRef
}

export interface Briefing {
  generated_at: string
  lines: BriefingLine[]
}

// ---------- overview (mocks/dev/overview.json) ----------

export interface Kpi {
  id: 'documents' | 'chunks' | 'sources' | 'answers_with_source' | 'median_answer_ms' | 'cost_week' | 'first_try_pass' | 'retried' | 'partial' | 'thumbs_up'
  label: string
  /** formatted for display, e.g. "91.4%" */
  value: string
  /** raw number */
  raw: number
  hint?: string
  /** last 14 days, for a sparkline */
  trend?: number[]
  /** where the number comes from (real API only): the module that owns it and the raw log it was counted from */
  module?: LinkModule
  log?: LogRef
  /** the same metric over the previous equal window; the UI shows the change and colours it good or bad */
  compare?: KpiCompare
}

/** `prev` is in the unit of the KPI's `raw`: pp = percentage points, ms = milliseconds, count = a plain number. */
export interface KpiCompare { prev: number; better: 'higher' | 'lower'; unit: 'pp' | 'ms' | 'count' }

export interface DayCount {
  /** YYYY-MM-DD */
  date: string
  count: number
}

export interface StageSummary {
  id: IngestStage
  label: string
  status: 'done' | 'running' | 'waiting' | 'failed'
  /** e.g. "14 of 14 files" */
  detail: string
  ms?: number
}

export interface AttentionItem {
  id: string
  severity: 'bad' | 'warn' | 'info'
  text: string
  module: LinkModule
  log?: LogRef
}

export interface OverviewData {
  current_slice: SliceId
  briefing: Briefing
  kpis: Kpi[]
  questions_per_day: DayCount[]
  last_run: { run_id: string; started_at: string; files: number; failed: number; stages: StageSummary[]; log: LogRef }
  errors_by_area: Array<{ area: LogArea; errors: number; warnings: number }>
  errors_log: LogRef
  attention: AttentionItem[]
}

// ---------- sources and documents (sources.json, documents.json) ----------

export type SourceKind = 'file_upload' | 'swagger_url' | 'postman_url' | 'git_repo'
export type SourceStatus = 'indexed' | 'stale' | 'paused' | 'indexing' | 'failed'
export type SourceAction = 'reindex' | 'pause' | 'resume' | 'remove'

export interface SourceItem {
  id: string
  kind: SourceKind
  name: string
  /** URL or repo location, for url/git kinds */
  location?: string
  documents: number
  chunks: number
  last_indexed: string
  status: SourceStatus
  /** git is real only later; the demo still shows it on mocks */
  slice?: SliceId
}

export type DocumentStatus = 'indexed' | 'indexing' | 'failed' | 'stale'

export interface DocumentItem {
  id: string
  name: string
  source_id: string
  chunks: number
  status: DocumentStatus
  updated_at: string
  /** reason when status is failed */
  error?: string
}

// ---------- feeds (backend GET /ingest/feeds, mocks/dev/feeds.json) ----------

/** Only 'file' exists in slice 1; later categories are added here and in CATEGORY_LABEL (ingest/feeds-logic.ts). */
export type FeedCategory = 'file'
export type FeedFileStatus = 'indexed' | 'failed' | 'flagged'

export interface FeedFile {
  name: string
  category: FeedCategory
  status: FeedFileStatus
  chunks: number
  error: { stage: string; code: string; message: string } | null
  /** original upload, when kept */
  raw_path: string | null
  /** copy of a failed file, when kept */
  failed_dir: string | null
  /** 1-based line of this file's error in the ingest log */
  log_line: number | null
}

export interface Feed {
  run_id: string
  category: FeedCategory
  started_at: string
  status: string
  files_count: number
  chunks: number
  failed: number
  files: FeedFile[]
}

// ---------- ingest (contract.md "Ingest") ----------

export type IngestStage = 'received' | 'loading' | 'chunking' | 'embedding' | 'writing_vectors' | 'saving'
export type IngestStatus = 'waiting' | 'running' | 'done' | 'failed'

export const INGEST_STAGES: IngestStage[] = ['received', 'loading', 'chunking', 'embedding', 'writing_vectors', 'saving']

export interface IngestProgressData {
  file: string
  stage: IngestStage
  status: IngestStatus
  done: number
  total: number
  message: string
}

export interface IngestErrorData {
  file: string
  code: string
  message: string
}

export interface IngestDoneData {
  files: number
  chunks: number
  failed: number
}

interface IngestEnvelope<T extends string, D> {
  v: 1
  session_id: string
  /** counts up from 0 within one run (or retry) stream */
  seq: number
  type: T
  data: D
}

export type IngestEvent =
  | IngestEnvelope<'ingest_progress', IngestProgressData>
  | IngestEnvelope<'ingest_error', IngestErrorData>
  | IngestEnvelope<'ingest_done', IngestDoneData>

/** What the add-data panel hands to the client (browser File objects are reduced to this). */
export interface IngestInput {
  name: string
  size_kb: number
  /** file extension kind or a URL kind */
  kind: 'json' | 'latex' | 'text' | 'pdf' | 'swagger_url' | 'postman_url' | (string & {})
}

/** One line per stage for one file; what the panel renders and what is saved across reloads. */
export interface IngestFileState {
  file: string
  stages: Record<IngestStage, { status: IngestStatus; done: number; total: number; message: string }>
  error?: { code: string; message: string; stage: IngestStage }
}

export interface IngestRunRecord {
  run_id: string
  started_at: string
  finished_at?: string
  files: IngestFileState[]
  summary?: IngestDoneData
}

/** mocks/dev/run.json: the scripted demo run */
export interface RunScript {
  run_files: Array<IngestInput & { chunks: number; fail?: { stage: IngestStage; code: string; message: string } }>
}

// ---------- pipeline (pipeline-schema.json, profiles.json) ----------

export type SettingValue = number | string | boolean

export interface SettingOption {
  value: string
  label: string
}

export interface SettingSchema {
  /** dotted, unique across the pipeline, e.g. "chunking.size" */
  key: string
  label: string
  type: 'number' | 'select' | 'toggle' | 'text' | 'range'
  default: SettingValue
  min?: number
  max?: number
  step?: number
  options?: SettingOption[]
  help?: string
  unit?: string
  required?: boolean
  /** text only: render a textarea */
  multiline?: boolean
  /** slice this setting lands in; later than current_slice = shown disabled with a tag */
  slice: SliceId
  /** real API: changing it means the index must be rebuilt */
  reindex?: boolean
  /** value of the step's group_selector this setting belongs to; settings without a group always show */
  group?: string
}

/** A step whose settings are split into groups ("Use for": chat, crag, ...), one group shown at a time. */
export interface GroupSelector {
  label: string
  options: SettingOption[]
}

export interface StepSchema {
  id: string
  label: string
  description: string
  /** slice of the step itself (earliest slice of its settings) */
  slice: SliceId
  /** optional: renders a select at the top of the step; only settings of the chosen group (plus ungrouped ones) show */
  group_selector?: GroupSelector
  settings: SettingSchema[]
}

export interface PipelineSchema {
  current_slice: SliceId
  steps: StepSchema[]
}

export interface Profile {
  id: string
  name: string
  values: Record<string, SettingValue>
  updated_at: string
  /** real API only */
  active?: boolean
  /** the built-in default profile: follows the environment settings, read-only */
  builtin?: boolean
  needs_reindex?: boolean
  reindex_keys?: string[]
}

export interface ProfileDiffEntry {
  key: string
  left: SettingValue | undefined
  right: SettingValue | undefined
}

// ---------- test lab (testset.json, test-results.json, playground.json) ----------

export interface TestQuestion {
  id: string
  question: string
  /** api_key values, e.g. "POST /orders" */
  expected_apis: string[]
  note?: string
}

export interface TestRow {
  question_id: string
  hit: boolean
  score: number
  ms: number
  answer: string
  /** api_keys of the retrieved chunks, best first */
  retrieved: string[]
}

export interface TestRun {
  profile_id: string
  ran_at: string
  rows: TestRow[]
}

export interface TestSummary {
  total: number
  hits: number
  hit_rate: number
  avg_score: number
  avg_ms: number
}

export interface TraceChunk {
  id: string
  source: string
  location: string
  score: number
  snippet: string
}

export interface TraceTool {
  name: string
  args: Record<string, unknown>
  result: Record<string, unknown>
  ms: number
  ok: boolean
}

export interface DebugTrace {
  chunks: TraceChunk[]
  tools: TraceTool[]
  prompt_tokens: number
  output_tokens: number
  total_ms: number
  /** latency per stage, in order */
  stages: Array<{ stage: string; ms: number }>
}

export interface PlaygroundAnswer {
  profile_id: string
  question: string
  answer: string
  /** the same answer in the user chat's structured shape; absent = show the plain text */
  structured?: AnswerData
  trace: DebugTrace
}

/** mocks/dev/playground.json */
export interface PlaygroundData {
  answers: Array<{ keywords: string[]; answer: string; structured?: AnswerData; trace: DebugTrace }>
  fallback: { answer: string; structured?: AnswerData; trace: DebugTrace }
}

// ---------- reports (reports.json: one entry per time range) ----------

export interface UsagePoint {
  /** ISO time of the bucket start (hourly for 24h, daily otherwise) */
  t: string
  label: string
  questions: number
  tokens_in: number
  tokens_out: number
  cost: number
}

export interface ReportsData {
  range: TimeRange
  usage: {
    briefing: BriefingLine
    totals: { questions: number; tokens_in: number; tokens_out: number; cost: number }
    points: UsagePoint[]
  }
  freshness: {
    briefing: BriefingLine
    sources: Array<{ source_id: string; name: string; age_days: number; stale: boolean }>
  }
  errors: {
    briefing: BriefingLine
    by_area: Array<{ area: LogArea; errors: number; warnings: number }>
    by_code: Array<{ code: string; area: LogArea; level: LogLevel; count: number; last_seen: string; log: LogRef; run_id?: string; run_name?: string; source?: string; phase?: string }>
    /** LLM calls that fell back to the backup model; absent on older backends */
    fallbacks?: FallbackSummary
  }
  api_gaps: {
    briefing: BriefingLine
    rows: Array<{ api: string; title: string; exists: boolean; asked: number; source?: string }>
  }
}

// ---------- logs (logs-index.json + parsed raw files) ----------

export interface LogEntry {
  /** 1-based line number in the raw file */
  line: number
  time: string
  level: LogLevel
  area: string
  message: string
}

export interface LogAreaInfo {
  area: LogArea
  label: string
  /** file name inside mocks/logs, e.g. "ingest.log" */
  file: string
  briefing: BriefingLine
  lines: number
  errors: number
  warnings: number
  /** last 24 h, one bucket per hour, oldest first */
  per_hour: Array<{ t: string; label: string; info: number; warn: number; error: number }>
}

/** mocks/dev/logs-index.json: only the hand-written part; counts and per_hour are computed from the raw files. */
export interface LogsIndexData {
  /** the mock "now": per_hour ends at this hour */
  now: string
  areas: Array<{ area: LogArea; label: string; file: string; briefing: BriefingLine }>
}

// ---------- the client ----------

export interface DevClient {
  getOverview(): Promise<OverviewData>

  listSources(): Promise<SourceItem[]>
  /** returns the updated list */
  sourceAction(id: string, action: SourceAction): Promise<SourceItem[]>
  addUrlSource(input: { kind: 'swagger_url' | 'postman_url' | 'git_repo'; location: string; name?: string }): Promise<SourceItem[]>
  listDocuments(): Promise<DocumentItem[]>
  /** newest feeds first, like GET /ingest/feeds?limit&offset */
  listFeeds(opts: { limit: number; offset: number }): Promise<Feed[]>

  /** the scripted demo files (one of them fails) */
  getDemoIngestFiles(): Promise<IngestInput[]>
  /** Start only from a click, never from an effect (StrictMode runs effects twice). */
  startIngest(inputs: IngestInput[], signal?: AbortSignal): AsyncIterable<IngestEvent>
  /** Re-runs the failed stage of one file and the stages after it; succeeds in the mock. */
  retryIngestFile(file: string, signal?: AbortSignal): AsyncIterable<IngestEvent>
  /** Saved across reloads. Stages still "running" in a saved run come back as failed with code "interrupted". */
  getLastIngestRun(): Promise<IngestRunRecord | null>

  getPipelineSchema(): Promise<PipelineSchema>
  listProfiles(): Promise<Profile[]>
  /** creates or replaces by id; returns the updated list */
  saveProfile(profile: Profile): Promise<Profile[]>
  deleteProfile(id: string): Promise<Profile[]>

  getTestSet(): Promise<TestQuestion[]>
  /** Canned per profile: a profile whose retrieval.mode is "hybrid" gets the hybrid-test results, others the default ones. */
  runTests(profile: Pick<Profile, 'id' | 'values'>): Promise<TestRun>
  askPlayground(profile: Pick<Profile, 'id' | 'values'>, question: string): Promise<PlaygroundAnswer>

  getReports(range: TimeRange): Promise<ReportsData>

  getLogIndex(): Promise<LogAreaInfo[]>
  getLogEntries(area: LogArea): Promise<LogEntry[]>
  getRawLog(area: LogArea): Promise<string>

  /** Clears the saved demo state (keys with the "backend-digger-dev-" prefix only) and reloads in-memory state. */
  reset(): void
}
