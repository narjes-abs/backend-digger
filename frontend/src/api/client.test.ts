import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from './client'
import type { ChatEvent } from './types'

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

const event = (seq: number, type: string, data: object) => JSON.stringify({ v: 1, session_id: 's', seq, type, data })

async function collect(iter: AsyncIterable<ChatEvent>) {
  const out: ChatEvent[] = []
  for await (const e of iter) out.push(e)
  return out
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('real chat client', () => {
  it('posts to VITE_API_URL/chat and reads events split across network chunks', async () => {
    vi.stubEnv('VITE_API_MODE', 'real')
    vi.stubEnv('VITE_API_URL', 'http://backend.test:9000/')
    const first = `data: ${event(0, 'status', { stage: 'retrieving', label: 'x' })}\n\n`
    const second = `data: ${event(1, 'token', { text: 'Hi' })}\n\ndata: ${event(2, 'done', { message_id: 'm' })}`
    const fetchMock = vi.fn().mockResolvedValue(sse([first.slice(0, 20), first.slice(20), second.slice(0, 15), second.slice(15)]))
    vi.stubGlobal('fetch', fetchMock)
    const events = await collect(createClient().send({ session_id: 's', message: 'hello', focus_id: 'r1' }))
    expect(events.map((e) => e.type)).toEqual(['status', 'token', 'done'])
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://backend.test:9000/chat')
    expect(JSON.parse(init.body)).toEqual({ session_id: 's', message: 'hello', focus_id: 'r1' })
  })

  it('defaults to the local backend and throws on an HTTP error', async () => {
    vi.stubEnv('VITE_API_MODE', 'real')
    vi.stubEnv('VITE_API_URL', '')
    const fetchMock = vi.fn().mockResolvedValue(new Response('nope', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(collect(createClient().send({ session_id: 's', message: 'x' }))).rejects.toThrow('Request failed (500)')
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8000/chat')
  })
})

describe('feedback', () => {
  it('real mode posts the rating to VITE_API_URL/feedback', async () => {
    vi.stubEnv('VITE_API_MODE', 'real')
    vi.stubEnv('VITE_API_URL', 'http://backend.test:9000/')
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await createClient().sendFeedback({ session_id: 's', message_id: 'm1', rating: 'down' })
    expect(res).toEqual({ ok: true })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://backend.test:9000/feedback')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ session_id: 's', message_id: 'm1', rating: 'down' })
  })

  it('real mode rejects on an HTTP error', async () => {
    vi.stubEnv('VITE_API_MODE', 'real')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 500 })))
    await expect(createClient().sendFeedback({ session_id: 's', message_id: 'm1', rating: 'up' })).rejects.toThrow('Request failed (500)')
  })

  it('mock mode resolves ok without a request', async () => {
    vi.stubEnv('VITE_API_MODE', 'mock')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await createClient().sendFeedback({ session_id: 's', message_id: 'm1', rating: 'up' })).toEqual({ ok: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
