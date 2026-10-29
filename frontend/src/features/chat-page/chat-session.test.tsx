// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatClient, ChatEvent } from '../../api/types'
import { ChatSessionProvider, useChatSession } from './chat-session'

afterEach(cleanup)

/** A client whose stream yields what the test pushes, so a test decides when the answer arrives. */
function controlledClient() {
  const queue: ChatEvent[] = []
  let finished = false
  let wake: (() => void) | undefined
  const client: ChatClient = {
    async *send() {
      for (;;) {
        const event = queue.shift()
        if (event) yield event
        else if (finished) return
        else await new Promise<void>((resolve) => (wake = resolve))
      }
    },
    async sendFeedback() {
      return { ok: true }
    },
  }
  return {
    client,
    push(...events: ChatEvent[]) {
      queue.push(...events)
      wake?.()
    },
    finish() {
      finished = true
      wake?.()
    },
  }
}

const token = (text: string): ChatEvent => ({ type: 'token', session_id: 's', data: { text } }) as ChatEvent
const done = (): ChatEvent => ({ type: 'done', session_id: 's', data: { message_id: 'm1' } }) as ChatEvent

function Consumer() {
  const { messages, loading, send, changeScenario } = useChatSession()
  return (
    <div>
      <button onClick={() => void send('how do I refund?')}>ask</button>
      <button onClick={() => changeScenario('many')}>switch</button>
      <p data-testid="loading">{String(loading)}</p>
      <ul>
        {messages.map((m) => (
          <li key={m.id} data-testid={m.role}>{m.text}</li>
        ))}
      </ul>
    </div>
  )
}

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

describe('ChatSessionProvider', () => {
  it('keeps the conversation and finishes a streaming answer while no page is mounted', async () => {
    const fake = controlledClient()
    const { rerender } = render(<ChatSessionProvider client={fake.client}><Consumer /></ChatSessionProvider>)
    act(() => screen.getByText('ask').click())
    fake.push(token('Use '))
    await flush()
    expect(screen.getByTestId('loading').textContent).toBe('true')

    rerender(<ChatSessionProvider client={fake.client}><span>dev console</span></ChatSessionProvider>)
    fake.push(token('POST /refunds'), done())
    fake.finish()
    await flush()

    rerender(<ChatSessionProvider client={fake.client}><Consumer /></ChatSessionProvider>)
    expect(screen.getByTestId('user').textContent).toBe('how do I refund?')
    expect(screen.getByTestId('assistant').textContent).toBe('Use POST /refunds')
    expect(screen.getByTestId('loading').textContent).toBe('false')
  })

  it('unlocks the input once the answer has arrived, before the stream ends', async () => {
    const fake = controlledClient()
    render(<ChatSessionProvider client={fake.client}><Consumer /></ChatSessionProvider>)
    act(() => screen.getByText('ask').click())
    fake.push({ type: 'answer', session_id: 's', data: {} } as unknown as ChatEvent)
    await flush()
    expect(screen.getByTestId('loading').textContent).toBe('false')
    fake.finish()
    await flush()
  })

  it('clears the conversation when the scenario changes', async () => {
    const fake = controlledClient()
    render(<ChatSessionProvider client={fake.client}><Consumer /></ChatSessionProvider>)
    act(() => screen.getByText('ask').click())
    fake.push(token('Hello'), done())
    fake.finish()
    await flush()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)

    act(() => screen.getByText('switch').click())
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByTestId('loading').textContent).toBe('false')
  })

  it('throws when the hook is used outside the provider', () => {
    expect(() => render(<Consumer />)).toThrow('ChatSessionProvider')
  })
})
