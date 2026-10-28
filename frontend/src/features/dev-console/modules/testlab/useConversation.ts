import { useState } from 'react'

export type SideKey = 'a' | 'b'
const newSession = () => `playground-${crypto.randomUUID()}`

/** Conversation state without React: one session id per side and a count of answers still running. */
export function createConversation(onBusy: (n: number) => void = () => {}) {
  let sessions: Record<SideKey, string> = { a: newSession(), b: newSession() }
  let busy = 0
  const set = (n: number) => { busy = n; onBusy(n) }
  return {
    sessionId: (side: SideKey) => sessions[side],
    /** a fresh conversation on both sides */
    reset() { sessions = { a: newSession(), b: newSession() } },
    busy: () => busy,
    /** marks `count` answers as running; the returned function marks one of them finished */
    begin(count: number): () => void {
      set(busy + count)
      return () => set(busy - 1)
    },
  }
}

/** Per-side conversation state of the Playground (session ids, running count). */
export function useConversation() {
  const [busy, setBusy] = useState(0)
  const [conv] = useState(() => createConversation(setBusy))
  return { busy, sessionId: conv.sessionId, reset: conv.reset, begin: conv.begin }
}
