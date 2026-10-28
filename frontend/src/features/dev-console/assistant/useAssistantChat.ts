import { useCallback, useEffect, useRef, useState } from 'react'
import { AssistantError, chat } from '../../../api/assistant-api'
import type { PageSnapshot } from '../../../api/assistant-types'
import { targetRoute } from './console-map'
import { newSessionId } from './session'
import { emptyTurn, foldEvent } from './turn-fold'
import type { Turn } from './turn-fold'
import { describeMissing, describePending, describeUiAction, validateUiAction } from './ui-action-model'
import type { UiAction } from './ui-action-model'

/** What the console did for a `ui_action` event, shown as a chip under the answer. */
export interface ActionChip {
  id: number
  text: string
  /** false when the target element was not on the page */
  found: boolean
  /** still looking for the element: no claim is made yet */
  pending?: boolean
  /** where the element lives, offered as a link when it was not found */
  href?: string
  /** goes back to the page the developer was on (only for actions that navigated) */
  undo?: () => void
  undone?: boolean
}
export interface ActionOutcome { found: boolean; undo?: () => void }
export type RunUiAction = (action: UiAction) => Promise<ActionOutcome>

export interface Message {
  id: number
  role: 'user' | 'assistant'
  text: string
  turn?: Turn
  /** page key the message was sent with (follow-ups only apply while still on that page) */
  pageKey?: string
  offline?: boolean
  actions?: ActionChip[]
}

const SESSION_KEY = 'dc-assistant-session'

function loadSession(): string {
  try {
    const s = sessionStorage.getItem(SESSION_KEY)
    if (s) return s
  } catch { /* storage blocked: the id lives in memory */ }
  const id = newSessionId()
  saveSession(id)
  return id
}
function saveSession(id: string) {
  try { sessionStorage.setItem(SESSION_KEY, id) } catch { /* ignore */ }
}

export interface AssistantChat {
  messages: Message[]
  busy: boolean
  /** page key of the last sent message (null before the first one) */
  lastSentKey: string | null
  send: (text: string, page: PageSnapshot, pageKey: string) => void
  markUndone: (messageId: number, chipId: number) => void
  newChat: () => void
  stop: () => void
}

export function useAssistantChat(runAction: RunUiAction): AssistantChat {
  const [messages, setMessages] = useState<Message[]>([])
  const [busy, setBusy] = useState(false)
  const [lastSentKey, setLastSentKey] = useState<string | null>(null)
  const session = useRef<string>('')
  const abort = useRef<AbortController | null>(null)
  const nextId = useRef(1)
  const runRef = useRef(runAction)
  useEffect(() => { runRef.current = runAction })
  if (!session.current) session.current = loadSession()

  useEffect(() => () => abort.current?.abort(), [])

  const stop = useCallback(() => { abort.current?.abort() }, [])

  const send = useCallback((text: string, page: PageSnapshot, pageKey: string) => {
    const q = text.trim()
    if (!q) return
    abort.current?.abort() // a spoken question during an answer replaces it
    const userId = nextId.current++
    const botId = nextId.current++
    const ctl = new AbortController()
    abort.current = ctl
    setBusy(true)
    setLastSentKey(pageKey)
    setMessages((m) => [...m, { id: userId, role: 'user', text: q }, { id: botId, role: 'assistant', text: '', turn: emptyTurn(), pageKey }])
    const patch = (fn: (m: Message) => Message) => setMessages((l) => l.map((m) => (m.id === botId ? fn(m) : m)))
    void (async () => {
      try {
        for await (const event of chat(session.current, q, page, ctl.signal)) {
          if (event.type === 'ui_action') {
            const action = validateUiAction(event.data)
            if (!action) continue
            const chipId = nextId.current++
            const pending = action.action !== 'navigate'
            patch((m) => ({ ...m, actions: [...(m.actions ?? []), { id: chipId, text: pending ? describePending(action) : describeUiAction(action), found: true, pending }] }))
            const settle = (c: ActionChip, found: boolean, undo?: () => void): ActionChip => ({
              ...c, found, pending: false, undo,
              text: found ? describeUiAction(action) : describeMissing(action),
              href: found || !action.target ? undefined : targetRoute(action.target),
            })
            // runs in the background: the answer keeps streaming while the page opens
            void runRef.current(action).then(
              (o) => patch((m) => ({ ...m, actions: m.actions?.map((c) => (c.id === chipId ? settle(c, o.found, o.undo) : c)) })),
              () => patch((m) => ({ ...m, actions: m.actions?.map((c) => (c.id === chipId ? settle(c, false) : c)) })),
            )
            continue
          }
          patch((m) => ({ ...m, turn: foldEvent(m.turn ?? emptyTurn(), event) }))
        }
        patch((m) => ({ ...m, turn: { ...(m.turn ?? emptyTurn()), done: true, status: '' } }))
      } catch (e) {
        if (ctl.signal.aborted) {
          patch((m) => ({ ...m, turn: { ...(m.turn ?? emptyTurn()), done: true, status: '' } }))
        } else {
          const offline = e instanceof AssistantError ? e.offline : false
          const message = e instanceof Error ? e.message : String(e)
          patch((m) => ({ ...m, offline, turn: { ...(m.turn ?? emptyTurn()), done: true, status: '', error: message } }))
        }
      } finally {
        if (abort.current === ctl) {
          abort.current = null
          setBusy(false)
        }
      }
    })()
  }, [])

  const newChat = useCallback(() => {
    abort.current?.abort()
    abort.current = null
    session.current = newSessionId()
    saveSession(session.current)
    setMessages([])
    setBusy(false)
    setLastSentKey(null)
  }, [])

  const markUndone = useCallback((messageId: number, chipId: number) => {
    setMessages((l) => l.map((m) => (m.id === messageId ? { ...m, actions: m.actions?.map((c) => (c.id === chipId ? { ...c, undone: true } : c)) } : m)))
  }, [])

  return { messages, busy, lastSentKey, send, markUndone, newChat, stop }
}
