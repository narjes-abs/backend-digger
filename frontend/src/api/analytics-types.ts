// Real analytics API (GET /analytics/..., backend/api/routers/analytics.py): the ReportsData slices of dev-types.ts plus
// the extra fields only the real API fills. Every extra is optional, so the mock slices fit the same types.
import type { LogRef, ReportsData } from './dev-types'

/** "Best and worst by metric": two plain sentences naming the winner and the loser. */
export interface Highlight { metric: string; best: string; worst: string }

export interface ToolUsage { tool: string; count: number; failed: number; avg_ms: number; last_line: number }

export type UsageSlice = Omit<ReportsData['usage'], 'totals'> & {
  totals: ReportsData['usage']['totals'] & { eval_turns?: number; eval_cost?: number }
  summary?: {
    answers_with_source_pct: number | null; answers_with_source: number; answers_looked_up: number
    median_answer_ms: number | null; error_turns: number; blocked_turns: number
    cost_per_question: number | null; busiest: { label: string; questions: number; t: string } | null
    highlights: Highlight[]
  }
  tools?: ToolUsage[]
}

export type FreshnessSource = ReportsData['freshness']['sources'][number] & { last_indexed?: string; documents?: number; chunks?: number; failed?: number }
export type FreshnessSlice = Omit<ReportsData['freshness'], 'sources'> & {
  sources: FreshnessSource[]
  summary?: { sources: number; stale: number; stale_days: number; undated: number; oldest: FreshnessSource | null; freshest: FreshnessSource | null; highlights: Highlight[] }
}

export type ErrorsSlice = ReportsData['errors'] & {
  points?: Array<{ t: string; label: string; errors: number; warnings: number }>
  summary?: {
    errors: number; warnings: number; worst_area: string | null; kinds: number; highlights: Highlight[]
    top_code: ReportsData['errors']['by_code'][number] | null
  }
}

export type GapKind = 'suggested' | 'no_match'
export type GapRow = ReportsData['api_gaps']['rows'][number] & {
  kind?: GapKind; origins?: string[]; first_asked?: string; last_asked?: string; log?: LogRef | null; run_id?: string | null
}
export type GapsSlice = Omit<ReportsData['api_gaps'], 'rows'> & {
  rows: GapRow[]
  summary?: { requests: number; distinct: number; suggested: number; no_match: number; top: { title: string; asked: number } | null; highlights: Highlight[] }
}

/** Answer check (corrective RAG) report: GET /analytics/reports/answers, read from the feedback store. */
export type CheckStatus = 'pass' | 'retried' | 'partial' | 'skipped'
export interface AnswerTotals {
  turns: number; checked: number; pass_first: number; retried: number; partial: number; skipped: number
  thumbs_up: number; thumbs_down: number; avg_extra_ms: number
}
export interface AnswerRates { pass_first_pct: number; retried_pct: number; partial_pct: number; thumbs_up_pct: number }
export interface AnswerReason { reason: string; phase: 'generation' | 'retrieval' | 'other'; count: number; log: LogRef }
export interface FeedbackRow {
  message_id: string; created_at: string; rating: 'up' | 'down'; comment?: string
  question: string; headline: string; check_status: CheckStatus | ''; reasons: string[]; apis: string[]; log: LogRef
}
export interface AnswersSlice {
  range: string
  totals: AnswerTotals; previous: AnswerTotals
  rates: AnswerRates; previous_rates: AnswerRates
  points: Array<{ label: string; turns: number; pass_first: number; retried: number; partial: number; skipped: number }>
  reasons: AnswerReason[]
  feedback: FeedbackRow[]
}

export type AnalyticsTab = 'usage' | 'freshness' | 'errors' | 'gaps' | 'answers'
export interface AnalyticsReportMap { usage: UsageSlice; freshness: FreshnessSlice; errors: ErrorsSlice; gaps: GapsSlice; answers: AnswersSlice }
