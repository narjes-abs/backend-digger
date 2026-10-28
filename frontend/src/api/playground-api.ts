/** What the Playground needs: answer a question with a trace and look up prices. The real one streams /chat; the offline one wraps the demo DevClient. */
import { createHttpClient } from './client'
import { DEV_API_URL, getRetrievalConfig, devApiEnabled } from './dev-real'
import type { RetrievalConfig } from './dev-real'
import type { DevClient, PlaygroundAnswer, Profile } from './dev-types'
import type { ChatClient, ChatEvent } from './types'

/** USD per 1M tokens, from `GET /retrieval/config`. `models` is the registry by model id; `in`/`out` are the chat prices
 * (back-compat), absent when the config has only the registry. */
export interface Pricing { in?: number; out?: number; models?: Record<string, { in: number; out: number }> }

interface ConfigLike {
  prices?: { chat_in: number; chat_out: number; unit: string } | null
  models?: Array<{ id: string; price_in: number | null; price_out: number | null }> | null
}

/** Prices of a `/retrieval/config` response: the model registry (`models`) plus the flat chat prices; null when neither is usable. */
export function pricingFromConfig(cfg: ConfigLike | null | undefined): Pricing | null {
  const models: Record<string, { in: number; out: number }> = {}
  for (const m of cfg?.models ?? []) if (m && typeof m.price_in === 'number' && typeof m.price_out === 'number' && Number.isFinite(m.price_in) && Number.isFinite(m.price_out)) models[m.id] = { in: m.price_in, out: m.price_out }
  const p = cfg?.prices
  const flat = p && p.unit === 'usd_per_1m_tokens' && Number.isFinite(p.chat_in) && Number.isFinite(p.chat_out) ? { in: p.chat_in, out: p.chat_out } : null
  const hasModels = Object.keys(models).length > 0
  if (!flat && !hasModels) return null
  return { ...(flat ?? {}), ...(hasModels ? { models } : {}) }
}

/** One step of an answer: a live chat event, or (offline only) the finished canned sample. */
export type PlaygroundStep = { kind: 'event'; event: ChatEvent } | { kind: 'offline'; answer: PlaygroundAnswer }

export interface PlaygroundApi {
  /** Streams the answer of `profile` to `question` within one conversation (`sessionId`). */
  ask(profile: Profile, question: string, sessionId: string, signal?: AbortSignal): AsyncIterable<PlaygroundStep>
  /** Prices of a profile (cached); null when the backend is old or unreachable, so cost shows n/a. */
  pricing(profileId: string): Promise<Pricing | null>
  /** Forget the cached prices (the profiles were edited, so a profile may now use another model). */
  dropPricing(): void
}

async function* offlineSteps(client: DevClient, profile: Profile, question: string): AsyncIterable<PlaygroundStep> {
  yield { kind: 'offline', answer: await client.askPlayground(profile, question) }
}

/** Real backend; when it cannot be reached before any event arrived (a network TypeError), falls back to the offline sample. */
export function realPlaygroundApi(
  offline: DevClient,
  deps: { chat?: ChatClient; config?: (profileId: string) => Promise<RetrievalConfig> } = {},
): PlaygroundApi {
  const chat = deps.chat ?? createHttpClient(DEV_API_URL)
  const config = deps.config ?? getRetrievalConfig
  const prices = new Map<string, Promise<Pricing | null>>()
  return {
    async *ask(profile, question, sessionId, signal) {
      let started = false
      try {
        for await (const event of chat.send({ session_id: sessionId, message: question, profile_id: profile.id }, signal)) {
          started = true
          yield { kind: 'event', event }
        }
      } catch (e) {
        if (started || !(e instanceof TypeError)) throw e
        try {
          yield* offlineSteps(offline, profile, question)
        } catch {
          throw e // the sample failed too: report the network error
        }
      }
    },
    pricing(profileId) {
      let p = prices.get(profileId)
      if (!p) {
        const mine = config(profileId).then(pricingFromConfig, () => null)
        p = mine
        prices.set(profileId, mine)
        void mine.then((v) => { if (!v && prices.get(profileId) === mine) prices.delete(profileId) })
      }
      return p
    },
    dropPricing() { prices.clear() },
  }
}

/** Offline only: the demo answers of the mock client, no prices. */
export function mockPlaygroundApi(offline: DevClient): PlaygroundApi {
  return {
    ask: (profile, question) => offlineSteps(offline, profile, question),
    pricing: () => Promise.resolve(null),
    dropPricing: () => {},
  }
}

/** The single mock/real switch (VITE_DEV_API_MODE) decides here, not in the component. */
export function createPlaygroundApi(offline: DevClient): PlaygroundApi {
  return devApiEnabled() ? realPlaygroundApi(offline) : mockPlaygroundApi(offline)
}
