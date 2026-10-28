import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { createClient, currentScenarioName, getScenario, SCENARIO_NAMES } from '../../api/client'
import type { ScenarioName } from '../../api/client'
import type { AnswerData, ChatEvent, FieldSpec, HeaderSpec, RequestSpec, ResponseSpec, ResultData } from '../../api/types'
import { GraphCanvas } from './graph/GraphCanvas'
import { MessageBubble } from './AnswerBubble'
import type { Rating } from './AnswerBubble'
import { submitRating } from './feedback'
import { FIRST_LINE, pushProgress } from './progress-logic'
import type { BrainState } from './graph/GraphCanvas'
import { buildLeaves, groupInfo, meterSegments } from './graph/leaves'
import { readTheme, saveTheme, THEMES } from '../../styles/themes'
import type { ThemeId } from '../../styles/themes'
import './chat-page.css'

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

const BASE_URL = 'https://api.example.com'
const WIDTH_KEY = 'backend-digger-panel-width'
const PANEL_DEFAULT = 440
const PANEL_MIN = 360
const ZOOM_MIN = 0.7
const ZOOM_MAX = 1.5

function panelMax(viewport: number) {
  return Math.max(PANEL_MIN, Math.min(viewport * 0.75, 1100))
}

function clampWidth(w: number, viewport: number) {
  return Math.round(Math.min(panelMax(viewport), Math.max(PANEL_MIN, w)))
}

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isFinite(n) && n > 0) return n
  } catch {
    /* storage unavailable: use the default */
  }
  return PANEL_DEFAULT
}

function saveWidth(w: number) {
  try {
    localStorage.setItem(WIDTH_KEY, String(w))
  } catch {
    /* storage unavailable: the width is just not remembered */
  }
}

function buildCurl(r: ResultData): string {
  const lines = [`curl -X ${r.method} ${BASE_URL}${r.path}`]
  const headers = r.request?.headers.filter((h) => h.example) ?? []
  const body = r.request?.body
  if (headers.length) {
    for (const h of headers) lines.push(`  -H "${h.name}: ${h.example}"`)
  } else {
    lines.push('  -H "Authorization: Bearer YOUR_TOKEN"')
    if (r.method !== 'GET' && r.method !== 'DELETE') lines.push('  -H "Content-Type: application/json"')
  }
  if (body && body.example !== undefined) {
    lines.push(`  -d '${formatExample(body.example).replace(/'/g, "'\\''")}'`)
  } else if (!r.request && r.method !== 'GET' && r.method !== 'DELETE') {
    lines.push("  -d '{}'")
  }
  return lines.join(' \\\n')
}

function formatExample(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function newId() {
  return Math.random().toString(36).slice(2, 10)
}

export function ChatPage() {
  const client = useMemo(() => createClient(), [])
  const sessionId = useRef(`session-${newId()}`)
  const [theme, setTheme] = useState<ThemeId>(readTheme)
  const [scenario, setScenario] = useState<ScenarioName>(currentScenarioName)
  const [zoom, setZoom] = useState(1)
  const [messages, setMessages] = useState<Message[]>([])
  const [results, setResults] = useState<ResultData[]>([])
  const [brainState, setBrainState] = useState<BrainState>('idle')
  const [progress, setProgress] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [followUps, setFollowUps] = useState<string[]>([])
  const [selectedLeafId, setSelectedLeafId] = useState<string | null>(null)
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const [panelWidth, setPanelWidth] = useState(readWidth)
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const [resizing, setResizing] = useState(false)
  const drag = useRef<{ x: number; w: number } | null>(null)
  const chatEnd = useRef<HTMLDivElement>(null)
  const runId = useRef(0)

  useEffect(() => saveTheme(theme), [theme])

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const shownWidth = clampWidth(panelWidth, viewport)
  const setWidth = useCallback((w: number, persist = true) => {
    const next = clampWidth(w, window.innerWidth)
    setPanelWidth(next)
    if (persist) saveWidth(next)
  }, [])
  const onHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, w: shownWidth }
    setResizing(true)
  }
  const onHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current) setWidth(drag.current.w + (drag.current.x - e.clientX), false)
  }
  const onHandleUp = () => {
    if (!drag.current) return
    drag.current = null
    setResizing(false)
    saveWidth(shownWidth)
  }
  const onHandleKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 96 : 24
    if (e.key === 'ArrowLeft') setWidth(shownWidth + step)
    else if (e.key === 'ArrowRight') setWidth(shownWidth - step)
    else return
    e.preventDefault()
  }

  const leaves = useMemo(() => buildLeaves(results), [results])
  const leafValid = selectedLeafId !== null && leaves.some((l) => l.id === selectedLeafId)
  const activeLeafId = leafValid ? selectedLeafId : null
  const selectedResult = results.find((r) => r.id === selectedResultId) ?? null
  const activeResult = activeLeafId ? selectedResult : null

  const clearSelection = useCallback(() => {
    setSelectedLeafId(null)
    setSelectedResultId(null)
    setCopied(false)
  }, [])

  const handleSelectLeaf = useCallback(
    (id: string | null) => {
      setCopied(false)
      if (id === null) return clearSelection()
      const leaf = leaves.find((l) => l.id === id)
      setSelectedLeafId(id)
      setSelectedResultId(leaf?.results[0]?.id ?? null)
    },
    [leaves, clearSelection],
  )

  const handleSelectResult = useCallback(
    (id: string) => {
      setCopied(false)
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

  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim()
      if (!text || loading) return
      const focusId = activeResult?.id
      const run = ++runId.current
      const answerId = `a-${newId()}`
      setDraft('')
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

  const changeScenario = (name: ScenarioName) => {
    const url = new URL(window.location.href)
    url.searchParams.set('scenario', name)
    window.history.replaceState(null, '', url)
    runId.current += 1
    setScenario(name)
    setMessages([])
    setResults([])
    setFollowUps([])
    setBrainState('idle')
    setProgress([])
    setLoading(false)
    clearSelection()
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void send(draft)
  }

  const copyCurl = async (r: ResultData) => {
    try {
      await navigator.clipboard.writeText(buildCurl(r))
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  const sampleQuestion = getScenario(scenario).question
  const hasAnswer = messages.length > 0

  return (
    <div className={`chat-page${resizing ? ' is-resizing' : ''}`}>
      <header className="topbar">
        <div className="topbar__brand">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className="topbar__mark">
            <circle cx="12" cy="12" r="4" fill="currentColor" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span>Backend Digger</span>
        </div>

        <div className="topbar__tools" role="group" aria-label="View">
          <button type="button" className="icon-btn" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(ZOOM_MAX, +(z + 0.1).toFixed(2)))}>+</button>
          <button type="button" className="icon-btn" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(ZOOM_MIN, +(z - 0.1).toFixed(2)))}>&minus;</button>
          <button type="button" className="icon-btn" aria-label="Reset view" onClick={() => setZoom(1)}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>

        <div className="topbar__right">
          {import.meta.env.VITE_API_MODE !== 'real' && (
            <label className="field">
              <span className="field__label">Scenario</span>
              <select value={scenario} onChange={(e) => changeScenario(e.target.value as ScenarioName)}>
                {SCENARIO_NAMES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          <div className="seg" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" className="seg__btn" aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>{t.label}</button>
            ))}
          </div>
          <Link to="/dev" className="seg__btn topbar__dev">Developer console</Link>
        </div>
      </header>

      <main className="stage" style={{ ['--panel-w' as string]: `${shownWidth}px` } as CSSProperties}>
        <section className="graph-area" aria-label="Result map">
          <div className="graph-area__zoom" style={{ ['--zoom' as string]: zoom }}>
            <GraphCanvas
              leaves={leaves}
              brainState={brainState}
              selectedLeafId={activeLeafId}
              selectedResultId={activeLeafId ? selectedResultId : null}
              onSelectLeaf={handleSelectLeaf}
              onSelectResult={handleSelectResult}
            />
          </div>
          <p className="status-line" role="status" aria-live="polite">
            {loading ? '' : hasAnswer ? '' : 'Ask about a feature to see which APIs it uses or needs.'}
          </p>
        </section>

        <aside className="panel" aria-label="Answer panel">
          <div
            className="resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panel"
            aria-valuemin={PANEL_MIN}
            aria-valuemax={Math.round(panelMax(viewport))}
            aria-valuenow={shownWidth}
            tabIndex={0}
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
            onKeyDown={onHandleKey}
            onDoubleClick={() => setWidth(PANEL_DEFAULT)}
          />
          <div className="panel__view">
            {activeResult ? (
              <DetailView
                result={activeResult}
                allResults={results}
                copied={copied}
                onBack={clearSelection}
                onPick={handleSelectResult}
                onCopy={() => void copyCurl(activeResult)}
              />
            ) : (
              <AnswerView
                results={results}
                leafCount={leaves.length}
                brainState={brainState}
                loading={loading}
                hasAnswer={hasAnswer}
                sampleQuestion={sampleQuestion}
                onSample={() => void send(sampleQuestion)}
              />
            )}
          </div>

          {hasAnswer && (
            <div className="panel__chat" aria-label="Conversation" aria-live="polite">
              {messages.map((m) => (
                <MessageBubble
                  key={m.id}
                  message={m}
                  loading={loading}
                  progress={progress}
                  onSelectResult={handleSelectResult}
                  onChoose={(text) => void send(text)}
                  onRate={(r) => rate(m.id, r)}
                />
              ))}
              <div ref={chatEnd} />
            </div>
          )}

          <div className="panel__ask">
            {followUps.length > 0 && !loading && (
              <ul className="chips" aria-label="Suggested follow-up questions">
                {followUps.map((q) => (
                  <li key={q}><button type="button" className="chip" onClick={() => void send(q)}>{q}</button></li>
                ))}
              </ul>
            )}
            {activeResult && (
              <div className="focus-chip">
                <span>Asking about: <strong>{activeResult.api_key}</strong></span>
                <button type="button" className="focus-chip__x" aria-label="Stop asking about this result" onClick={clearSelection}>&times;</button>
              </div>
            )}
            <form className="askbar" onSubmit={onSubmit}>
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={activeResult ? `Ask about ${activeResult.api_key}...` : 'Ask a question...'}
                aria-label="Ask a question"
                disabled={loading}
              />
              <button type="submit" className="askbar__send" aria-label="Send question" disabled={loading || !draft.trim()}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7-7-1z" fill="currentColor" /></svg>
              </button>
            </form>
          </div>
        </aside>
      </main>
    </div>
  )
}

/* ---------- right panel: answer view ---------- */

interface AnswerViewProps {
  results: ResultData[]
  leafCount: number
  brainState: BrainState
  loading: boolean
  hasAnswer: boolean
  sampleQuestion: string
  onSample(): void
}

function AnswerView({ results, leafCount, brainState, loading, hasAnswer, sampleQuestion, onSample }: AnswerViewProps) {
  if (!hasAnswer) {
    return (
      <div className="card card--intro">
        <h2 className="card__title">Hi, I'm Backend Digger.</h2>
        <p className="intro__lead">
          Search your APIs with me, or describe what you need and I'll find the endpoints behind it, with their
          owners, their status, and any gaps.
        </p>
        <p className="intro__lead">Try asking how to refund a payment, or what it would take to sell gift cards at checkout.</p>
        <button type="button" className="chip" onClick={onSample}>Try: {sampleQuestion}</button>
      </div>
    )
  }
  const real = results.filter((r) => r.group !== 'suggested')
  const suggested = results.filter((r) => r.group === 'suggested' && r.suggestion?.enough_info)
  const apiCount = new Set(real.map((r) => r.api_key)).size
  const onlyWeak = real.every((r) => r.score < 0.5)
  const deprecated = results.filter((r) => r.status === 'deprecated').length
  const conflicts = new Set(results.filter((r) => r.conflict).map((r) => r.api_key)).size

  let summary: string
  if (loading && results.length === 0) summary = 'Searching the sources...'
  else if (brainState === 'nothing' || (results.length === 0 && !loading)) summary = 'No matching API was found in the searched sources.'
  else if (suggested.length > 0 && onlyWeak) summary = `No strong match. 1 new API is suggested, next to ${real.length} related ones.`
  else {
    const matches = real.length > apiCount ? ` (${real.length} matches)` : ''
    const strongKinds = new Set(real.map((r) => r.group)).size
    summary = `Found ${apiCount} ${apiCount === 1 ? 'API' : 'APIs'}${matches} in ${strongKinds} ${strongKinds === 1 ? 'kind' : 'kinds'} of sources.`
    if (suggested.length > 0) summary += ' 1 missing API is suggested.'
  }
  const flags: string[] = []
  if (deprecated) flags.push(`${deprecated} deprecated`)
  if (conflicts) flags.push(`${conflicts} where sources disagree`)

  return (
    <>
      <div className="card">
        <h2 className="card__label">Answer summary</h2>
        <p className="card__big">{summary}</p>
        {flags.length > 0 && <p className="muted"><span className="warn-dot" aria-hidden="true" /> {flags.join(', ')}</p>}
        {leafCount > 0 && <p className="muted">Select a card on the map to see its details.</p>}
      </div>
    </>
  )
}

/* ---------- right panel: detail view ---------- */

interface DetailViewProps {
  result: ResultData
  allResults: ResultData[]
  copied: boolean
  onBack(): void
  onPick(id: string): void
  onCopy(): void
}

function Meter({ score }: { score: number }) {
  const filled = meterSegments(score)
  return (
    <span className="meter" role="img" aria-label={`Match strength ${filled} of 3`}>
      {[1, 2, 3].map((i) => <span key={i} className={`meter__seg${i <= filled ? ' is-on' : ''}`} />)}
    </span>
  )
}

function DetailView({ result, allResults, copied, onBack, onPick, onCopy }: DetailViewProps) {
  const info = groupInfo(result.group)
  const isSuggested = result.group === 'suggested'
  const near = (result.suggestion?.near ?? []).map((id) => allResults.find((r) => r.id === id)).filter((r): r is ResultData => !!r)

  return (
    <>
      <div className="detail-top">
        <button type="button" className="back" onClick={onBack}>&larr; Back to answer</button>
      </div>

      <div className="card">
        <p className="detail-title">
          <span className="mono"><span className="method">{result.method}</span> {result.path}</span>
          <span className="tag" style={{ ['--tag' as string]: info.colorVar }}>{isSuggested ? 'Suggested' : info.label}</span>
        </p>
        <p className="card__big">{result.title}</p>
        <dl className="facts">
          <dt>Owner</dt><dd>{result.team ?? 'Not known'}</dd>
          <dt>Status</dt>
          <dd><span className={`status status--${result.status}`}>{result.status === 'deprecated' ? 'Deprecated' : isSuggested ? 'Not built yet' : 'Active'}</span></dd>
          <dt>Platforms</dt><dd>{result.platforms.length ? result.platforms.join(', ') : 'Not known'}</dd>
          {result.last_updated && (<><dt>Last updated</dt><dd>{result.last_updated}</dd></>)}
          {!isSuggested && (
            <>
              <dt>Match</dt>
              <dd className="match">
                <span className="match__value" title={result.match_reason}><Meter score={result.score} /> <span>{Math.round(result.score * 100)}%</span></span>
                <button type="button" className="chip match__copy" onClick={onCopy}>{copied ? 'Copied' : 'Copy curl'}</button>
              </dd>
            </>
          )}
        </dl>
      </div>

      {isSuggested && result.suggestion && (
        <div className="card">
          <h2 className="card__label">Why it is suggested</h2>
          <p>{result.suggestion.why}</p>
          {near.length > 0 && (
            <>
              <h2 className="card__label">Would sit next to</h2>
              <ul className="picker">
                {near.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="picker__btn" onClick={() => onPick(r.id)}>
                      <span className="mono">{r.api_key}</span>
                      <span className="muted">{groupInfo(r.group).label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {result.conflict && (
        <div className="card card--warn">
          <h2 className="card__label"><span className="warn-dot" aria-hidden="true" /> Sources disagree</h2>
          <p>{result.conflict}</p>
        </div>
      )}

      <Collapsible key={`req-${result.id}`} title={isSuggested ? 'Proposed request' : 'Request'} summary={requestSummary(result.request)}>
        <RequestBody request={result.request} />
      </Collapsible>
      <Collapsible key={`res-${result.id}`} title={isSuggested ? 'Proposed response' : 'Response'} summary={result.responses?.length ? result.responses.map((r) => r.status).join(' · ') : 'Not documented'}>
        <ResponseBody responses={result.responses} />
      </Collapsible>
    </>
  )
}

/* ---------- request / response sections ---------- */

const NOT_DOCUMENTED = 'Not documented in this source'

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function requestSummary(req?: RequestSpec): string {
  if (!req) return 'Not documented'
  const parts: string[] = []
  if (req.headers.length) parts.push(plural(req.headers.length, 'header'))
  if (req.query?.length) parts.push(plural(req.query.length, 'query field'))
  if (req.body) parts.push('body')
  return parts.length ? parts.join(' · ') : 'Nothing required'
}

function Collapsible({ title, summary, children, small }: { title: string; summary?: string; children: ReactNode; small?: boolean }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className={small ? 'collapsible collapsible--small' : 'card collapsible'}>
      <button type="button" className="collapsible__btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="collapsible__caret" aria-hidden="true">{open ? '\u25BE' : '\u25B8'}</span>
        <span className={small ? 'collapsible__small-title' : 'card__label'}>{title}</span>
        {summary && !open && <span className="muted collapsible__summary">{summary}</span>}
      </button>
      <div id={id} hidden={!open} className="collapsible__body">{open && children}</div>
    </div>
  )
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 1800)
    } catch {
      setDone(false)
    }
  }
  return <button type="button" className="chip" onClick={() => void copy()}>{done ? 'Copied' : label}</button>
}

function CodeBlock({ value, copyLabel }: { value: unknown; copyLabel: string }) {
  const text = formatExample(value)
  return (
    <div className="codebox">
      <div className="codebox__bar"><CopyButton text={text} label={copyLabel} /></div>
      <pre className="code code--dark"><code>{text}</code></pre>
    </div>
  )
}

function HeaderTable({ headers }: { headers: HeaderSpec[] }) {
  return (
    <div className="table-wrap">
      <table className="spec">
        <thead><tr><th>Header</th><th>Required</th><th>Example</th><th>Note</th></tr></thead>
        <tbody>
          {headers.map((h) => (
            <tr key={h.name}>
              <td className="mono">{h.name}</td><td>{h.required ? 'Yes' : 'No'}</td>
              <td className="mono">{h.example ?? ''}</td><td>{h.note ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function FieldTable({ fields, first }: { fields: FieldSpec[]; first: string }) {
  return (
    <div className="table-wrap">
      <table className="spec">
        <thead><tr><th>{first}</th><th>Type</th><th>Required</th><th>Note</th></tr></thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.name}>
              <td className="mono">{f.name}</td><td>{f.type}</td><td>{f.required ? 'Yes' : 'No'}</td><td>{f.note ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RequestBody({ request }: { request?: RequestSpec }) {
  if (!request) return <p className="muted">{NOT_DOCUMENTED}</p>
  const { headers, query, body } = request
  return (
    <>
      {headers.length > 0 && (<><h3 className="sub">Headers</h3><HeaderTable headers={headers} /></>)}
      {query && query.length > 0 && (<><h3 className="sub">Query</h3><FieldTable fields={query} first="Field" /></>)}
      {body && (
        <>
          <h3 className="sub">Body <span className="muted mono">{body.content_type}</span></h3>
          {body.fields && body.fields.length > 0 && <FieldTable fields={body.fields} first="Field" />}
          {body.example !== undefined && <CodeBlock value={body.example} copyLabel="Copy body" />}
        </>
      )}
      {headers.length === 0 && !query?.length && !body && <p className="muted">Nothing is required.</p>}
    </>
  )
}

function ResponseBody({ responses }: { responses?: ResponseSpec[] }) {
  if (!responses?.length) return <p className="muted">{NOT_DOCUMENTED}</p>
  return (
    <ul className="responses">
      {responses.map((r) => (
        <li key={r.status} className="responses__row">
          <p className="responses__head">
            <span className={`status ${r.status >= 400 ? 'status--deprecated' : ''}`}>{r.status}</span>
            <span>{r.description}</span>
          </p>
          {r.example !== undefined && (
            <Collapsible small title="Example body"><CodeBlock value={r.example} copyLabel="Copy" /></Collapsible>
          )}
        </li>
      ))}
    </ul>
  )
}
