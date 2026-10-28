import { describe, expect, it, vi } from 'vitest'
import { createConversation } from './useConversation'

describe('conversation state', () => {
  it('keeps a separate session id per side and renews both on reset', () => {
    const c = createConversation()
    const { a, b } = { a: c.sessionId('a'), b: c.sessionId('b') }
    expect(a).not.toBe(b)
    expect(c.sessionId('a')).toBe(a)
    c.reset()
    expect(c.sessionId('a')).not.toBe(a)
    expect(c.sessionId('b')).not.toBe(b)
  })

  it('counts running answers up and down', () => {
    const seen: number[] = []
    const c = createConversation((n) => seen.push(n))
    const done = c.begin(2)
    expect(c.busy()).toBe(2)
    done()
    expect(c.busy()).toBe(1)
    done()
    expect(c.busy()).toBe(0)
    expect(seen).toEqual([2, 1, 0])
  })

  it('does not notify before anything starts', () => {
    const onBusy = vi.fn()
    createConversation(onBusy)
    expect(onBusy).not.toHaveBeenCalled()
  })
})
