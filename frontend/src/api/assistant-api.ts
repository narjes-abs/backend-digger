/** Transport of the developer assistant: POST /assistant/chat (SSE) and GET /assistant/status. */
import type { AssistantEvent, PageSnapshot } from './assistant-types'
import { readSse } from './client'
import { authFetch } from './auth'
import { backendStartHint } from './backend-status'
import { DEV_API_URL } from './dev-real'

/** Friendly text for a failed request; `status` is the HTTP status when the server answered at all. */
export function offlineMessage(error: unknown, status?: number): string {
  if (status === 404 || status === 405) return 'The assistant is not available on this backend yet (POST /assistant/chat was not found).'
  if (status === undefined) return 'The assistant needs the backend, and it is not reachable right now.'
  return error instanceof Error ? error.message : String(error)
}

export class AssistantError extends Error {
  /** true when the backend (or this endpoint) cannot be reached, so the panel shows the offline notice */
  offline: boolean
  constructor(message: string, offline: boolean) {
    super(message)
    this.offline = offline
  }
}

/** POST /assistant/chat and yield its server-sent events. Throws AssistantError with a friendly message. */
export async function* chat(sessionId: string, message: string, page: PageSnapshot, signal?: AbortSignal): AsyncIterable<AssistantEvent> {
  let response: Response
  try {
    response = await authFetch(`${DEV_API_URL}/assistant/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ session_id: sessionId, message, page }),
      signal,
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new AssistantError(offlineMessage(e), true)
  }
  if (!response.ok) {
    let detail = ''
    try { const b = (await response.json()) as { detail?: unknown }; if (typeof b.detail === 'string') detail = b.detail } catch { /* keep the status */ }
    const notThere = response.status === 404 || response.status === 405
    throw new AssistantError(detail || offlineMessage(new Error(`HTTP ${response.status}`), response.status), notThere)
  }
  try {
    yield* readSse<AssistantEvent>(response)
  } catch (e) {
    if (signal?.aborted) throw e
    throw new AssistantError('The connection to the assistant was interrupted.', false)
  }
}

export interface AssistantStatus { online: boolean; detail: string }

/** GET /assistant/status: online when it answers (index size etc. are not needed here). */
export async function getStatus(signal?: AbortSignal): Promise<AssistantStatus> {
  try {
    const r = await authFetch(`${DEV_API_URL}/assistant/status`, { signal })
    if (r.ok) return { online: true, detail: '' }
    return { online: false, detail: r.status === 404 ? 'The assistant endpoint is not on this backend yet.' : `The assistant answered with HTTP ${r.status}.` }
  } catch {
    if (signal?.aborted) return { online: true, detail: '' }
    return { online: false, detail: `The backend is not reachable.${backendStartHint() ? ` Start it with: ${backendStartHint()}` : ' Try again in a moment.'}` }
  }
}
