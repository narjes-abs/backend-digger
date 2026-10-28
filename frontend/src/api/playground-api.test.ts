import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatClient, ChatEvent } from './types'
import type { DevClient, PlaygroundAnswer, Profile } from './dev-types'
import { createPlaygroundApi, mockPlaygroundApi, realPlaygroundApi } from './playground-api'
import type { PlaygroundStep } from './playground-api'

const profile = { id: 'p1', name: 'P1', values: {} } as unknown as Profile
const ev = (seq: number) => ({ v: 1, session_id: 's', seq, type: 'token', data: { text: 'x' } }) as unknown as ChatEvent
const sample = { profile_id: 'p1', question: 'q', answer: 'canned' } as unknown as PlaygroundAnswer
const offline = (ask = vi.fn(() => Promise.resolve(sample))) => ({ askPlayground: ask }) as unknown as DevClient
const chatOf = (send: ChatClient['send']): ChatClient => ({ send, sendFeedback: () => Promise.resolve({ ok: true }) })
const failing = (e: Error) => () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(e) }) }) as AsyncIterable<ChatEvent>
async function collect(it: AsyncIterable<PlaygroundStep>) {
  const out: PlaygroundStep[] = []
  for await (const s of it) out.push(s)
  return out
}

afterEach(() => vi.unstubAllEnvs())

describe('real playground api', () => {
  it('streams chat events with the session and profile of the question', async () => {
    const send = vi.fn(async function* () { yield ev(1); yield ev(2) })
    const api = realPlaygroundApi(offline(), { chat: chatOf(send) })
    const steps = await collect(api.ask(profile, 'hi', 'sess-1'))
    expect(steps.map((s) => s.kind)).toEqual(['event', 'event'])
    expect(send).toHaveBeenCalledWith({ session_id: 'sess-1', message: 'hi', profile_id: 'p1' }, undefined)
  })

  it('falls back to the offline sample on a network TypeError before any event', async () => {
    const send = failing(new TypeError('Failed to fetch'))
    const ask = vi.fn(() => Promise.resolve(sample))
    const steps = await collect(realPlaygroundApi(offline(ask), { chat: chatOf(send) }).ask(profile, 'q', 's'))
    expect(steps).toEqual([{ kind: 'offline', answer: sample }])
    expect(ask).toHaveBeenCalledWith(profile, 'q')
  })

  it('does not fall back after events arrived, nor on other errors', async () => {
    const ask = vi.fn(() => Promise.resolve(sample))
    const midway = () => (async function* () { yield ev(1); throw new TypeError('cut') })() as AsyncIterable<ChatEvent>
    await expect(collect(realPlaygroundApi(offline(ask), { chat: chatOf(midway) }).ask(profile, 'q', 's'))).rejects.toThrow('cut')
    const http = failing(new Error('Request failed (500)'))
    await expect(collect(realPlaygroundApi(offline(ask), { chat: chatOf(http) }).ask(profile, 'q', 's'))).rejects.toThrow('Request failed (500)')
    expect(ask).not.toHaveBeenCalled()
  })

  it('reports the network error when the sample fails too', async () => {
    const send = failing(new TypeError('Failed to fetch'))
    const api = realPlaygroundApi(offline(vi.fn(() => Promise.reject(new Error('sample')))), { chat: chatOf(send) })
    await expect(collect(api.ask(profile, 'q', 's'))).rejects.toThrow('Failed to fetch')
  })

  it('looks a profile\'s prices up once, and again after a failed lookup', async () => {
    const cfg = { prices: { chat_in: 1, chat_out: 2, unit: 'usd_per_1m_tokens' } }
    const config = vi.fn().mockResolvedValue(cfg)
    const api = realPlaygroundApi(offline(), { chat: chatOf(vi.fn()), config })
    expect(await api.pricing('p1')).toEqual({ in: 1, out: 2 })
    await api.pricing('p1')
    expect(config).toHaveBeenCalledTimes(1)
    await api.pricing('p2')
    expect(config).toHaveBeenCalledTimes(2)

    const failingCfg = vi.fn().mockRejectedValue(new Error('down'))
    const bad = realPlaygroundApi(offline(), { chat: chatOf(vi.fn()), config: failingCfg })
    expect(await bad.pricing('p1')).toBeNull()
    await bad.pricing('p1')
    expect(failingCfg).toHaveBeenCalledTimes(2)
  })

  it('looks prices up again after dropPricing (a profile was edited)', async () => {
    const config = vi.fn().mockResolvedValue({ prices: { chat_in: 1, chat_out: 2, unit: 'usd_per_1m_tokens' } })
    const api = realPlaygroundApi(offline(), { chat: chatOf(vi.fn()), config })
    await api.pricing('p1')
    api.dropPricing()
    await api.pricing('p1')
    expect(config).toHaveBeenCalledTimes(2)
  })

  it('hands the abort signal to the chat stream so leaving the page ends it', async () => {
    const ac = new AbortController()
    let seen: AbortSignal | undefined
    const send = vi.fn(async function* (_req: unknown, signal?: AbortSignal) { seen = signal; yield ev(1) })
    await collect(realPlaygroundApi(offline(), { chat: chatOf(send as ChatClient['send']) }).ask(profile, 'q', 's', ac.signal))
    expect(seen).toBe(ac.signal)
  })
})

describe('offline playground api and the switch', () => {
  it('mock api answers from the demo client and has no prices', async () => {
    const api = mockPlaygroundApi(offline())
    expect(await collect(api.ask(profile, 'q', 's'))).toEqual([{ kind: 'offline', answer: sample }])
    expect(await api.pricing('p1')).toBeNull()
  })

  it('VITE_DEV_API_MODE=mock picks the offline api without touching the network', async () => {
    vi.stubEnv('VITE_DEV_API_MODE', 'mock')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const api = createPlaygroundApi(offline())
    await collect(api.ask(profile, 'q', 's'))
    await api.pricing('p1')
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
