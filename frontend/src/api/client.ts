import type { ChatClient, ChatEvent, ChatRequest, FeedbackRequest, Scenario } from './types'
import { authFetch } from './auth'
import normal from '../../../mocks/conversations/normal.json'
import many from '../../../mocks/conversations/many.json'
import suggest from '../../../mocks/conversations/suggest.json'
import nothing from '../../../mocks/conversations/nothing.json'

export type ScenarioName = Scenario['name']

export const SCENARIO_NAMES: ScenarioName[] = ['normal', 'many', 'suggest', 'nothing']

const SCENARIOS: Record<ScenarioName, Scenario> = {
  normal: normal as unknown as Scenario,
  many: many as unknown as Scenario,
  suggest: suggest as unknown as Scenario,
  nothing: nothing as unknown as Scenario,
}

/** Scenario named in the address (?scenario=...), default `normal`. */
export function currentScenarioName(): ScenarioName {
  const wanted = new URLSearchParams(window.location.search).get('scenario')
  return SCENARIO_NAMES.find((n) => n === wanted) ?? 'normal'
}

export function getScenario(name: ScenarioName): Scenario {
  return SCENARIOS[name]
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function createMockClient(): ChatClient {
  return {
    async *send(request: ChatRequest): AsyncIterable<ChatEvent> {
      const scenario = SCENARIOS[currentScenarioName()]
      const events = request.focus_id ? scenario.focused_reply : scenario.events
      for (const event of events) {
        await sleep(120 + Math.random() * 180)
        yield { ...event, session_id: request.session_id } as ChatEvent
      }
    },
    async sendFeedback() {
      return { ok: true }
    },
  }
}

/** Reads server-sent events (`data: <json>` lines) from a streaming response body; also used by the developer assistant. */
export async function* readSse<T>(response: Response): AsyncIterable<T> {
  if (!response.body) throw new Error(`Request failed (${response.status})`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('data:')) yield JSON.parse(line.slice(5).trim()) as T
      }
    }
    buffer += decoder.decode()
    if (buffer.startsWith('data:')) yield JSON.parse(buffer.slice(5).trim()) as T
  } finally {
    reader.cancel().catch(() => {})
  }
}

/** Real mode: POST the request, read server-sent events. */
export function createHttpClient(baseUrl: string): ChatClient {
  return {
    async *send(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatEvent> {
      const response = await authFetch(`${baseUrl}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(request),
        signal,
      })
      if (!response.ok || !response.body) throw new Error(`Request failed (${response.status})`)
      yield* readSse<ChatEvent>(response)
    },
    async sendFeedback(request: FeedbackRequest) {
      const response = await authFetch(`${baseUrl}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      if (!response.ok) throw new Error(`Request failed (${response.status})`)
      return (await response.json()) as { ok: boolean }
    },
  }
}

/** True when the chat runs on the demo scenarios, so the page offers the scenario picker. */
export function canPickScenario(): boolean {
  return import.meta.env.VITE_API_MODE !== 'real'
}

export function createClient(): ChatClient {
  const mode = import.meta.env.VITE_API_MODE ?? 'mock'
  if (mode === 'mock') return createMockClient()
  const baseUrl = String(import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/+$/, '')
  return createHttpClient(baseUrl)
}
