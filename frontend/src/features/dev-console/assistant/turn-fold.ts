/** Folds the assistant's event stream into one turn (text, tool lines, sources, follow-ups). */
import type { AssistantEvent } from '../../../api/assistant-types'

export interface ToolLine { id: string; name: string; args?: Record<string, unknown>; state: 'running' | 'ok' | 'failed'; ms?: number; result?: Record<string, unknown> }
export interface SourceRef { id: string; label: string; location?: string }

export interface Turn {
  text: string
  status: string
  tools: ToolLine[]
  sources: SourceRef[]
  followUps: string[]
  done: boolean
  error?: string
}

export const emptyTurn = (): Turn => ({ text: '', status: '', tools: [], sources: [], followUps: [], done: false })

export function toolSentence(name: string, state: ToolLine['state']): string {
  const label = name.replace(/_/g, ' ')
  return state === 'running' ? `Running ${label}` : state === 'failed' ? `${label} failed` : `Used ${label}`
}

/** Folds one event into the turn (pure: returns a new turn). Unknown events are ignored. */
export function foldEvent(turn: Turn, event: AssistantEvent): Turn {
  switch (event.type) {
    case 'status':
      return { ...turn, status: event.data.label ?? event.data.stage ?? '' }
    case 'token':
      return { ...turn, text: turn.text + (event.data.text ?? ''), status: '' }
    case 'tool_call':
      return { ...turn, status: '', tools: [...turn.tools, { id: event.data.call_id, name: event.data.name, args: event.data.args, state: 'running' }] }
    case 'tool_result': {
      const d = event.data
      const known = turn.tools.some((t) => t.id === d.call_id)
      const apply = (t: ToolLine): ToolLine => ({ ...t, state: d.ok === false ? 'failed' : 'ok', ms: d.ms, result: d.result })
      const tools = known ? turn.tools.map((t) => (t.id === d.call_id ? apply(t) : t)) : [...turn.tools, apply({ id: d.call_id, name: d.name ?? 'tool', state: 'running' })]
      return { ...turn, tools }
    }
    case 'source': {
      const d = event.data
      const label = d.location ?? d.path ?? d.title ?? d.id ?? ''
      if (!label || turn.sources.some((s) => s.label === label)) return turn
      return { ...turn, sources: [...turn.sources, { id: d.id ?? label, label, location: d.location }] }
    }
    case 'error':
      return { ...turn, status: '', done: true, error: event.data.message }
    case 'done':
      return { ...turn, status: '', done: true, followUps: (event.data.follow_ups ?? []).filter((q) => typeof q === 'string' && q.trim()).slice(0, 3) }
    default:
      return turn
  }
}

export function foldEvents(events: AssistantEvent[]): Turn {
  return events.reduce(foldEvent, emptyTurn())
}
