import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { contextLabel } from './snapshot'
import { suggestionsFor } from './suggestions'
import { toolSentence } from './turn-fold'
import { clearHighlight } from './ui-actions'
import { useVoice, VOICE_MISSING, VOICE_PRIVACY } from './useVoice'
import type { PageSnapshot } from '../../../api/assistant-types'
import type { ToolLine } from './turn-fold'
import { getStatus } from '../../../api/assistant-api'
import type { AssistantChat, Message } from './useAssistantChat'
import { Markdown } from './AssistantMarkdown'
import { DEV_MODULES } from '../registry'

interface Props {
  open: boolean
  chat: AssistantChat
  page: PageSnapshot
  pageKey: string
  changed: boolean
  onMinimise: () => void
  onNavigate: (href: string) => void
  onReveal: (id: string) => void
}

function compactJson(v: unknown): string {
  try {
    const s = JSON.stringify(v)
    return s.length > 300 ? `${s.slice(0, 299)}…` : s
  } catch {
    return ''
  }
}

function Tool({ t }: { t: ToolLine }) {
  const sentence = toolSentence(t.name, t.state)
  return (
    <details className={`da-tool da-tool--${t.state}`}>
      <summary>{sentence}{t.ms !== undefined ? ` · ${Math.round(t.ms)} ms` : ''}</summary>
      {t.args && Object.keys(t.args).length > 0 && <div className="da-tool__body"><span className="dc-faint">Input</span> <code className="da-code">{compactJson(t.args)}</code></div>}
      {t.result && Object.keys(t.result).length > 0 && <div className="da-tool__body"><span className="dc-faint">Result</span> <code className="da-code">{compactJson(t.result)}</code></div>}
    </details>
  )
}

function Bubble({ m, onNavigate, onReveal, onUndo }: { m: Message; onNavigate: (href: string) => void; onReveal: (id: string) => void; onUndo: (messageId: number, chipId: number) => void }) {
  if (m.role === 'user') return <div className="da-msg da-msg--user">{m.text}</div>
  const t = m.turn
  if (!t) return null
  return (
    <div className="da-msg da-msg--bot">
      {t.tools.length > 0 && <div className="da-tools">{t.tools.map((x) => <Tool key={x.id} t={x} />)}</div>}
      {t.text && <Markdown text={t.text} onNavigate={onNavigate} onTarget={onReveal} />}
      {!t.done && !t.text && <p className="da-status" role="status">{t.status || 'Thinking...'}</p>}
      {!t.done && t.text && t.status && <p className="da-status" role="status">{t.status}</p>}
      {t.sources.length > 0 && (
        <details className="da-sources">
          <summary>Sources ({t.sources.length})</summary>
          <p>{t.sources.map((s) => <code key={s.id} className="da-code">{s.label}</code>)}</p>
        </details>
      )}
      {m.actions?.map((c) => (
        <p key={c.id} className="da-action">
          <span className={`dc-tag da-action__tag${c.found ? '' : ' dc-tag--warn'}`} title="The console did this for you" role={c.pending ? 'status' : undefined}>{c.text}</span>
          {!c.found && c.href && <button type="button" className="dc-btn dc-btn--sm" onClick={() => onNavigate(c.href as string)}>Open it</button>}
          {c.undo && !c.undone && <button type="button" className="dc-btn dc-btn--sm dc-btn--ghost" onClick={() => { c.undo?.(); onUndo(m.id, c.id) }}>Undo</button>}
          {c.undone && <span className="dc-faint">Undone</span>}
        </p>
      ))}
      {t.error && <p className="da-error" role="alert">{t.error}</p>}
    </div>
  )
}

export function AssistantPanel({ open, chat, page, pageKey, changed, onMinimise, onNavigate, onReveal }: Props) {
  const [text, setText] = useState('')
  const [notice, setNotice] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const speakNext = useRef(false)
  const speakId = useRef<number | null>(null)
  const sendRef = useRef<(q: string) => void>(() => {})

  useEffect(() => {
    sendRef.current = (q: string) => { stick.current = true; chat.send(q, page, pageKey) }
  })

  const voice = useVoice({
    onInterim: (t) => setText(t),
    onFinal: (t) => { setText(''); speakNext.current = true; sendRef.current(t) },
    onBargeIn: () => chat.stop(),
  })

  const mod = DEV_MODULES.find((m) => m.route === page.module)
  const chip = contextLabel(mod?.label ?? page.module, page.title)

  // offline notice: ask the backend when the panel opens
  useEffect(() => {
    if (!open) return
    const ctl = new AbortController()
    void getStatus(ctl.signal).then((s) => setNotice(s.online ? '' : s.detail))
    inputRef.current?.focus()
    return () => ctl.abort()
  }, [open])

  useEffect(() => {
    const el = logRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat.messages, open])

  const last = [...chat.messages].reverse().find((m) => m.role === 'assistant')

  // spoken answers: start speaking as soon as the first sentence is complete, keep going while tokens stream in
  const { speaker, talk, canSpeak } = voice
  const lastId = last?.id
  useEffect(() => {
    if (lastId === undefined || lastId === speakId.current) return
    if (speakNext.current || talk) {
      speakNext.current = false
      speakId.current = lastId
      if (canSpeak) speaker.begin()
    }
  }, [lastId, talk, canSpeak, speaker])
  const lastText = last?.turn?.text
  const lastDone = last?.turn?.done
  useEffect(() => {
    if (!canSpeak || lastId === undefined || speakId.current !== lastId) return
    speaker.update(lastText ?? '')
    if (lastDone) speaker.end()
  }, [lastText, lastDone, lastId, canSpeak, speaker])

  const followUps = last && last.pageKey === pageKey ? last.turn?.followUps : undefined
  const suggestions = suggestionsFor(page.module, followUps)
  const failedOffline = chat.messages.some((m) => m.offline)

  function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!text.trim() || chat.busy) return
    stick.current = true
    if (voice.listening && !voice.talk) voice.toggleMic()
    chat.send(text, page, pageKey)
    setText('')
  }
  function clear() {
    chat.newChat()
    voice.stopSpeaking()
    speakNext.current = false
    speakId.current = null
    clearHighlight()
    setText('')
    inputRef.current?.focus()
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
  }
  function ask(q: string) {
    if (chat.busy) return
    stick.current = true
    chat.send(q, page, pageKey)
  }

  return (
    <section className="da-panel" role="dialog" aria-label="Developer assistant" hidden={!open}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onMinimise() } }}>
      <header className="da-head">
        <div className="da-head__row">
          <h2 className="da-title">Assistant{chat.messages.length > 0 && <span className="da-fab__live da-title__live" title="Conversation open" />}</h2>
          <div className="da-head__actions">
            <button type="button" className="dc-btn dc-btn--sm" title="Clear the conversation and start a new session" onClick={clear}>Clear</button>
            <button type="button" className="dc-btn dc-btn--sm da-min" aria-label="Minimise the assistant" title="Minimise (Esc)" onClick={onMinimise}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
            </button>
          </div>
        </div>
        <p className="da-chip" aria-live="polite">
          <span className="dc-tag" title={`Route: ${page.route}`}>{chip}</span>
          {changed && <span className="dc-tag dc-tag--warn" title="The page changed since your last message; the next message uses the new context.">updated</span>}
        </p>
      </header>

      <div className="da-log" ref={logRef} aria-live="polite" aria-relevant="additions text"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {chat.messages.length === 0 && (
          <p className="da-hello">Ask about this page, the project docs or the live data. I answer from the page you are on first.</p>
        )}
        {chat.messages.map((m) => <Bubble key={m.id} m={m} onNavigate={onNavigate} onReveal={onReveal} onUndo={chat.markUndone} />)}
      </div>

      <footer className="da-foot">
        {(notice || failedOffline) && (
          <p className="da-offline" role="status">{notice || 'The assistant could not be reached.'} Questions will work once the backend is running.</p>
        )}
        {!chat.busy && (
          <div className="da-suggest" role="group" aria-label="Suggested questions">
            {suggestions.map((q) => <button key={q} type="button" className="da-suggest__btn" onClick={() => ask(q)}>{q}</button>)}
          </div>
        )}
        {voice.speaking && (
          <p className="da-voice-row"><span className="dc-faint">Speaking...</span> <button type="button" className="dc-btn dc-btn--sm" onClick={voice.stopSpeaking}>Stop speaking</button></p>
        )}
        {(!voice.canListen || voice.error) && <p className="da-voice-note" role="status">{voice.error || VOICE_MISSING}</p>}
        <form className="da-form" onSubmit={submit}>
          <textarea ref={inputRef} className="dc-input da-input" rows={1} value={text} placeholder={voice.listening ? 'Listening...' : 'Ask about this page...'} aria-label="Message to the assistant"
            onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
          <div className="da-voice" role="group" aria-label="Voice">
            <button type="button" className={`dc-btn da-mic${voice.listening ? ' is-on' : ''}`} aria-pressed={voice.listening} disabled={!voice.canListen}
              title={voice.canListen ? `Speak a question (${VOICE_PRIVACY})` : VOICE_MISSING} aria-label="Speak a question" onClick={voice.toggleMic}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
            <button type="button" className={`dc-btn dc-btn--sm da-talk${voice.talk ? ' is-on' : ''}`} aria-pressed={voice.talk} disabled={!voice.canListen}
              title={voice.canListen ? `Talk mode: keeps listening and speaks every answer; talking again interrupts the voice (${VOICE_PRIVACY}; headphones work best)` : VOICE_MISSING} onClick={voice.toggleTalk}>Talk</button>
          </div>
          {chat.busy
            ? <button type="button" className="dc-btn" onClick={chat.stop}>Stop</button>
            : <button type="submit" className="dc-btn dc-btn--primary" disabled={!text.trim()}>Send</button>}
        </form>
      </footer>
    </section>
  )
}
