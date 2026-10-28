/** Wire types of the developer assistant: the page snapshot sent with a message and the server-sent events that come back. */

export interface PageSnapshot {
  /** path + query, e.g. /dev/evaluation?tab=compare */
  route: string
  module: string
  tab: string
  title: string
  context: Record<string, unknown>
}

interface Env<T extends string, D> { type: T; data: D; seq?: number; session_id?: string }
export type AssistantEvent =
  | Env<'status', { stage?: string; label?: string }>
  | Env<'tool_call', { call_id: string; name: string; args?: Record<string, unknown> }>
  | Env<'tool_result', { call_id: string; name?: string; ok?: boolean; result?: Record<string, unknown>; ms?: number }>
  | Env<'token', { text: string }>
  | Env<'source', { id?: string; title?: string; location?: string; path?: string; snippet?: string; score?: number }>
  | Env<'ui_action', { action?: string; route?: string; target?: string; label?: string }>
  | Env<'error', { code?: string; message: string; recoverable?: boolean }>
  | Env<'done', { message_id?: string; usage?: { input_tokens: number; output_tokens: number }; follow_ups?: string[] }>
