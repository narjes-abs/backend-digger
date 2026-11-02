import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createClient, currentScenarioName } from '../../api/client'
import type { ScenarioName } from '../../api/client'
import type { AnswerData, ChatClient, ChatEvent, ResultData } from '../../api/types'
import type { Rating } from './AnswerBubble'
import { submitRating } from './feedback'
import { FIRST_LINE, pushProgress } from './progress-logic'
import type { BrainState } from './graph/GraphCanvas'
import { buildLeaves } from './graph/leaves'
import type { Leaf } from './graph/leaves'

interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  error?: boolean
  /** structured answer; when set it is shown instead of the streamed text */
  answer?: AnswerData
  /** known once the turn is done; needed for the thumbs */
  messageId?: string
  rating?: Rating
}

export interface ChatSession {
  scenario: ScenarioName
  messages: Message[]
  results: ResultData[]
  brainState: BrainState
  progress: string[]
  loading: boolean
  followUps: string[]
  draft: string
  leaves: Leaf[]
  activeLeafId: string | null
  selectedResultId: string | null
  activeResult: ResultData | null
  send(rawText: string): Promise<void>
  rate(id: string, rating: Rating): void
  changeScenario(name: ScenarioName): void
  selectLeaf(id: string | null): void
  selectResult(id: string): void
  clearSelection(): void
  /** Back to the opening card: empties the conversation and starts a fresh session. */
  newChat(): void
  setDraft(text: string): void
}

const ChatSessionContext = createContext<ChatSession | null>(null)

function newId() {
  return Math.random().toString(36).slice(2, 10)
}

/** Holds the conversation above the routes, so it (and a stream still running) survives a visit to another page. */
export function ChatSessionProvider({ children, client: given }: { children: ReactNode; client?: ChatClient }) {
  const client = useMemo(() => given ?? createClient(), [given])
  const sessionId = useRef(`session-${newId()}`)
  const [scenario, setScenario] = useState<ScenarioName>(currentScenarioName)
  const [messages, setMessages] = useState<Message[]>([])
  const [results, setResults] = useState<ResultData[]>([])
  const [brainState, setBrainState] = useState<BrainState>('idle')
  const [progress, setProgress] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [followUps, setFollowUps] = useState<string[]>([])
  const [selectedLeafId, setSelectedLeafId] = useState<string | null>(null)
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const runId = useRef(0)
  const autoSelect = useRef(false) // a new search just started: open its first card once the results are in

  const leaves = useMemo(() => buildLeaves(results), [results])
  const leafValid = selectedLeafId !== null && leaves.some((l) => l.id === selectedLeafId)
  const activeLeafId = leafValid ? selectedLeafId : null
  const selectedResult = results.find((r) => r.id === selectedResultId) ?? null
  const activeResult = activeLeafId ? selectedResult : null

  const clearSelection = useCallback(() => {
    setSelectedLeafId(null)
    setSelectedResultId(null)
  }, [])

  const selectLeaf = useCallback(
    (id: string | null) => {
      if (id === null) return clearSelection()
      const leaf = leaves.find((l) => l.id === id)
      setSelectedLeafId(id)
      setSelectedResultId(leaf?.results[0]?.id ?? null)
    },
    [leaves, clearSelection],
  )

  const selectResult = useCallback(
    (id: string) => {
      const current = leaves.find((l) => l.id === activeLeafId)
      const keepLeaf =
        current &&
        (current.results.some((r) => r.id === id) ||
          current.results.some((r) => r.suggestion?.near.includes(id)))
      if (!keepLeaf) {
        const owner = leaves.find((l) => l.results.some((r) => r.id === id))
        if (owner) setSelectedLeafId(owner.id)
      }
      setSelectedResultId(id)
    },
    [leaves, activeLeafId],
  )

  useEffect(() => {
    if (!autoSelect.current || loading) return
    autoSelect.current = false
    const first = leaves[0]
    if (first && selectedLeafId === null) selectLeaf(first.id) // opens the best group's best result
  }, [loading, leaves, selectedLeafId, selectLeaf])

  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim()
      if (!text || loading) return
      const focusId = activeResult?.id
      const run = ++runId.current
      const answerId = `a-${newId()}`
      setDraft('')
      autoSelect.current = !focusId
      setLoading(true)
      setProgress([FIRST_LINE])
      setMessages((m) => [...m, { id: `u-${newId()}`, role: 'user', text }, { id: answerId, role: 'assistant', text: '' }])
      if (!focusId) {
        setResults([])
        setFollowUps([])
        clearSelection()
        setBrainState('searching')
      }
      let found = focusId ? results.length : 0
      const apply = (event: ChatEvent) => {
        switch (event.type) {
          case 'status':
            setProgress((lines) => pushProgress(lines, event))
            break
          case 'result':
            found += 1
            setResults((prev) => (prev.some((r) => r.id === event.data.id) ? prev : [...prev, event.data]))
            break
          case 'answer':
            setMessages((m) => m.map((x) => (x.id === answerId ? { ...x, answer: event.data } : x)))
            setLoading(false)
            break
          case 'token':
            setMessages((m) => m.map((x) => (x.id === answerId ? { ...x, text: x.text + event.data.text } : x)))
            break
          case 'error':
            setMessages((m) => m.map((x) => (x.id === answerId ? { ...x, text: event.data.message, error: true } : x)))
            break
          case 'done':
            setMessages((m) => m.map((x) => (x.id === answerId ? { ...x, messageId: event.data.message_id } : x)))
            if (event.data.follow_ups) setFollowUps(event.data.follow_ups)
            if (!focusId) setBrainState(found > 0 ? 'answered' : 'nothing')
            break
          default:
            break
        }
      }
      try {
        for await (const event of client.send({ session_id: sessionId.current, message: text, focus_id: focusId })) {
          if (run !== runId.current) return
          apply(event)
        }
      } catch (err) {
        if (run !== runId.current) return
        const message = err instanceof Error ? err.message : 'Something went wrong'
        setMessages((m) => m.map((x) => (x.id === answerId ? { ...x, text: message, error: true } : x)))
        if (!focusId) setBrainState('idle')
      } finally {
        if (run === runId.current) {
          setLoading(false)
          setProgress([])
        }
      }
    },
    [client, loading, activeResult, results.length, clearSelection],
  )

  const rate = useCallback(
    (id: string, rating: Rating) => {
      const target = messages.find((m) => m.id === id)
      if (!target || !submitRating(client, sessionId.current, target, rating)) return
      setMessages((m) => m.map((x) => (x.id === id ? { ...x, rating } : x)))
    },
    [client, messages],
  )

  const changeScenario = useCallback(
    (name: ScenarioName) => {
      const url = new URL(window.location.href)
      url.searchParams.set('scenario', name)
      window.history.replaceState(null, '', url)
      runId.current += 1
      autoSelect.current = false
      setScenario(name)
      setMessages([])
      setResults([])
      setFollowUps([])
      setBrainState('idle')
      setProgress([])
      setLoading(false)
      clearSelection()
    },
    [clearSelection],
  )

  const newChat = useCallback(() => {
    runId.current += 1 // a stream still running stops writing into the cleared chat
    autoSelect.current = false
    sessionId.current = `session-${newId()}`
    setMessages([])
    setResults([])
    setFollowUps([])
    setBrainState('idle')
    setProgress([])
    setLoading(false)
    setDraft('')
    clearSelection()
  }, [clearSelection])

  const value: ChatSession = {
    scenario,
    messages,
    results,
    brainState,
    progress,
    loading,
    followUps,
    draft,
    leaves,
    activeLeafId,
    selectedResultId,
    activeResult,
    send,
    rate,
    changeScenario,
    selectLeaf,
    selectResult,
    clearSelection,
    newChat,
    setDraft,
  }
  return <ChatSessionContext.Provider value={value}>{children}</ChatSessionContext.Provider>
}

export function useChatSession(): ChatSession {
  const session = useContext(ChatSessionContext)
  if (!session) throw new Error('useChatSession must be used inside ChatSessionProvider')
  return session
}
