import { useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { FormEvent } from 'react'
import type { Profile } from '../../../../api/dev-types'
import { createHttpClient } from '../../../../api/client'
import { DEV_API_URL, getRetrievalConfig } from '../../../../api/dev-real'
import { StageStrip } from '../../../../components/charts'
import { useDevClient } from '../../context'
import { CheckChip, RawLogLink } from '../../components'
import { formatMs } from './lab-logic'
import { bestSummary, checkSummary, compareTraces, foldEvents, formatCost, pricingFromConfig, traceFromMock } from './playground-logic'
import type { PlaygroundTrace, Pricing, TimedEvent } from './playground-logic'

interface Side { profileId: string; state: 'running' | 'done' | 'failed'; trace?: PlaygroundTrace; failure?: string; offline?: boolean }
interface ChatItem { id: number; question: string; a: Side; b?: Side }

const SUGGESTIONS = ['How do I create an order?', 'Which header does a payment need?', 'Is there an API to refund to a saved card?']
const newSession = () => `playground-${crypto.randomUUID()}`
const real = createHttpClient(DEV_API_URL)

function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (/Request failed \((\d+)\)/.test(m)) return `The backend answered with an error (${/\((\d+)\)/.exec(m)?.[1]}). Try again, or check the backend log.`
  return m
}
const priceCache = new Map<string, Promise<Pricing | null>>()
/** Prices of a profile (cached); null when the backend is old or unreachable, so cost shows n/a. */
function pricingOf(profileId: string): Promise<Pricing | null> {
  let p = priceCache.get(profileId)
  if (!p) {
    p = getRetrievalConfig(profileId).then(pricingFromConfig, () => null)
    priceCache.set(profileId, p)
    void p.then((v) => { if (!v) priceCache.delete(profileId) })
  }
  return p
}
const isNetwork = (e: unknown) => e instanceof TypeError

export function Playground({ profiles, profileId, onProfile }: { profiles: Profile[]; profileId: string; onProfile: (id: string) => void }) {
  const devClient = useDevClient()
  const [items, setItems] = useState<ChatItem[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(0)
  const [compare, setCompare] = useState(false)
  const [otherId, setOtherId] = useState(() => (profiles.find((p) => p.id !== profileId) ?? profiles[0]).id)
  const sessions = useRef({ a: newSession(), b: newSession() })
  const nextId = useRef(1)
  const nameOf = (id: string) => profiles.find((p) => p.id === id)?.name ?? id

  function patch(id: number, key: 'a' | 'b', side: Side) {
    setItems((l) => l.map((i) => (i.id === id ? { ...i, [key]: side } : i)))
  }

  async function runSide(id: number, key: 'a' | 'b', pid: string, question: string) {
    const t0 = performance.now()
    const events: TimedEvent[] = []
    const side: Side = { profileId: pid, state: 'running' }
    patch(id, key, side)
    const pricing = await pricingOf(pid)
    try {
      for await (const event of real.send({ session_id: sessions.current[key], message: question, profile_id: pid })) {
        events.push({ event, at: performance.now() - t0 })
        patch(id, key, { ...side, trace: foldEvents(events, { pricing, totalMs: performance.now() - t0 }) })
      }
      patch(id, key, { ...side, state: 'done', trace: foldEvents(events, { pricing, totalMs: performance.now() - t0 }) })
    } catch (e) {
      if (events.length === 0 && isNetwork(e)) {
        try {
          const m = await devClient.askPlayground(profiles.find((p) => p.id === pid) ?? profiles[0], question)
          patch(id, key, { profileId: pid, state: 'done', offline: true, trace: traceFromMock(m.answer, m.trace, pricing) })
          return
        } catch { /* fall through to the friendly error */ }
      }
      patch(id, key, { ...side, state: 'failed', failure: events.length ? friendly(e) : `Could not reach the backend. ${friendly(e)}`, trace: events.length ? foldEvents(events, { pricing, totalMs: performance.now() - t0 }) : undefined })
    }
  }

  async function ask(question: string) {
    const q = question.trim()
    if (!q || busy > 0) return
    const id = nextId.current++
    const aId = profileId
    const bId = otherId
    setItems((l) => [...l, { id, question: q, a: { profileId: aId, state: 'running' }, b: compare ? { profileId: bId, state: 'running' } : undefined }])
    setText('')
    setBusy(compare ? 2 : 1)
    const done = () => setBusy((n) => n - 1)
    void runSide(id, 'a', aId, q).finally(done)
    if (compare) void runSide(id, 'b', bId, q).finally(done)
  }

  function newChat() {
    sessions.current = { a: newSession(), b: newSession() }
    setItems([])
  }

  const lastItem = items[items.length - 1]
  const sideSummary = (s?: Side) => s && ({
    profile: nameOf(s.profileId),
    state: s.state,
    failure: s.failure,
    offline: s.offline,
    tools: s.trace?.tools.length,
    sources: s.trace?.sources.length,
    tokens: s.trace ? s.trace.inputTokens + s.trace.outputTokens : undefined,
    cost_usd: s.trace?.cost ?? undefined,
    total_ms: s.trace ? Math.round(s.trace.totalMs) : undefined,
    no_good_match: s.trace?.noGoodMatch || undefined,
    error: s.trace?.error ?? undefined,
  })
  usePageContext({
    tab: 'playground',
    title: 'Playground',
    context: { profile: nameOf(profileId), compare_with: compare ? nameOf(otherId) : undefined, questions_asked: items.length, last_question: lastItem?.question, last_a: sideSummary(lastItem?.a), last_b: sideSummary(lastItem?.b) },
  })

  function submit(e: FormEvent) { e.preventDefault(); void ask(text) }

  return (
    <>
      <div className="testlab-toolbar">
        <label className="dc-field">
          Profile{compare ? ' A' : ''}
          <select className="dc-input" data-assist-id="playground-profile" value={profileId} onChange={(e) => onProfile(e.target.value)}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? ' (active)' : ''}</option>)}
          </select>
        </label>
        {compare && (
          <label className="dc-field">
            Profile B
            <select className="dc-input" value={otherId} onChange={(e) => setOtherId(e.target.value)}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? ' (active)' : ''}</option>)}
            </select>
          </label>
        )}
        <label className="sc-mode"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Side by side</label>
        <button type="button" className="dc-btn dc-btn--sm" onClick={newChat} disabled={busy > 0}>New chat</button>
      </div>

      <div className="testlab-chat" role="log" aria-live="polite" aria-label="Playground conversation">
        {items.length === 0 && <p className="dc-empty">Ask a question below. Every answer comes with a debug trace.</p>}
        {items.map((i, idx) => {
          const last = idx === items.length - 1
          return (
            <div key={i.id} className="testlab-msg">
              <p className="testlab-bubble testlab-bubble--q">{i.question}</p>
              {i.b ? (
                <>
                  <div className="testlab-side">
                    <AnswerCard side={i.a} name={nameOf(i.a.profileId)} open={last} />
                    <AnswerCard side={i.b} name={nameOf(i.b.profileId)} open={last} />
                  </div>
                  {i.a.trace && i.b.trace && i.a.state === 'done' && i.b.state === 'done' && <CompareRow a={i.a} b={i.b} nameA={nameOf(i.a.profileId)} nameB={nameOf(i.b.profileId)} />}
                </>
              ) : <AnswerCard side={i.a} name={nameOf(i.a.profileId)} open={last} />}
            </div>
          )
        })}
      </div>

      <form className="testlab-form" data-assist-id="playground-input" onSubmit={submit}>
        <input className="dc-input" aria-label="Question" placeholder="Ask about an API" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="dc-btn dc-btn--primary" disabled={busy > 0 || !text.trim()}>{busy > 0 ? 'Asking...' : 'Ask'}</button>
      </form>
      <div className="testlab-chips" aria-label="Example questions">
        {SUGGESTIONS.map((s) => <button key={s} type="button" className="dc-btn dc-btn--sm" disabled={busy > 0} onClick={() => { void ask(s) }}>{s}</button>)}
      </div>
    </>
  )
}

function AnswerCard({ side, name, open }: { side: Side; name: string; open: boolean }) {
  const t = side.trace
  return (
    <div className="testlab-answer">
      <p className="testlab-meta">Profile "{name}"{side.offline ? ' - offline sample (backend not reachable)' : ''}</p>
      {side.state === 'running' && !t?.answer && <p className="testlab-meta" role="status">Thinking...</p>}
      {t?.answer && <p className="testlab-bubble testlab-bubble--a">{t.answer}</p>}
      {(side.failure || t?.error) && <p className="dc-error" role="alert">{side.failure ?? t?.error}</p>}
      {t && <Summary t={t} running={side.state === 'running'} />}
      {t && <Trace t={t} open={open && side.state === 'done' && !!t.noGoodMatch} />}
    </div>
  )
}

function Summary({ t, running }: { t: PlaygroundTrace; running: boolean }) {
  return (
    <p className="testlab-stats" aria-label="Answer summary">
      <span><b>Time</b> {formatMs(t.totalMs)}{running ? '...' : ''}</span>
      <span><b>Tools</b> {t.tools.length}</span>
      <span><b>Sources</b> {t.sources.length}</span>
      <span><b>Tokens</b> {(t.inputTokens + t.outputTokens).toLocaleString('en-US')}</span>
      <span><b>Cost</b> {t.cost === null ? 'n/a' : formatCost(t.cost)}{t.model ? ` (${t.model})` : ''}</span>
      {t.noGoodMatch && <span className="dc-tag dc-tag--warn">No good match</span>}
    </p>
  )
}

function Trace({ t, open }: { t: PlaygroundTrace; open: boolean }) {
  const stages = t.stages.map((s, i) => ({ id: `${s.stage}-${i}`, label: s.label, status: 'done' as const, detail: formatMs(s.ms) }))
  return (
    <details className="testlab-trace" data-assist-id="playground-trace" open={open}>
      <summary>Debug trace: {formatMs(t.totalMs)}, {t.inputTokens.toLocaleString('en-US')} in / {t.outputTokens.toLocaleString('en-US')} out tokens, {t.cost === null ? 'cost n/a' : formatCost(t.cost)}</summary>
      <div className="testlab-trace__body">
        {t.check && (
          <div>
            <h4>Answer check</h4>
            <p className="testlab-meta" style={{ margin: 0 }}><CheckChip status={t.check.status} /> {checkSummary(t.check)}</p>
          </div>
        )}
        {stages.length > 0 && <StageStrip stages={stages} title="Timeline" desc="Time spent in each stage of this answer" />}
        <div>
          <h4>Tool calls ({t.tools.length})</h4>
          {t.tools.length === 0 && <p className="dc-muted" style={{ margin: 0 }}>No tool was called.</p>}
          {t.tools.map((x) => (
            <div key={x.call_id} className="testlab-tool">
              <div className="dc-row">
                <strong>{x.name}</strong>
                <span className={`dc-tag ${x.ok === null ? '' : x.ok ? 'dc-tag--ok' : 'dc-tag--bad'}`}>{x.ok === null ? 'running' : x.ok ? 'ok' : 'failed'}</span>
                {x.ms !== null && <span className="dc-faint">{formatMs(x.ms)}</span>}
                {x.resultSize !== null && <span className="dc-faint">{x.resultSize.toLocaleString('en-US')} chars</span>}
              </div>
              <details>
                <summary className="testlab-meta">Arguments and result</summary>
                <pre className="testlab-code">{JSON.stringify(x.args, null, 2)}</pre>
                {x.result && <pre className="testlab-code">{JSON.stringify(x.result, null, 2)}</pre>}
              </details>
            </div>
          ))}
          {t.tools.length > 0 && <p className="testlab-meta"><RawLogLink log={{ area: 'agent' }}>Open agent log</RawLogLink></p>}
        </div>
        <div>
          <h4>Retrieved sources ({t.sources.length})</h4>
          {t.sources.length === 0 ? <p className="dc-muted" style={{ margin: 0 }}>No source was retrieved.</p> : (
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Score</th><th scope="col">Source</th><th scope="col">Location</th></tr></thead>
                <tbody>{t.sources.map((s) => <tr key={s.id}><td>{s.score.toFixed(2)}</td><td>{s.source}</td><td className="testlab-mono">{s.location}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <p className="testlab-meta"><RawLogLink log={{ area: 'retrieval' }}>Open retrieval log</RawLogLink></p>
        </div>
        <div>
          <h4>Results ({t.results.length})</h4>
          {t.results.length === 0 ? <p className="dc-muted" style={{ margin: 0 }}>No API result.</p> : (
            <ul className="testlab-list">{t.results.map((r, i) => <li key={`${r.api_key}-${i}`}><strong>{r.api_key}</strong> <span className="dc-faint">{r.group}</span></li>)}</ul>
          )}
        </div>
      </div>
    </details>
  )
}

function CompareRow({ a, b, nameA, nameB }: { a: Side; b: Side; nameA: string; nameB: string }) {
  const c = compareTraces(a.trace as PlaygroundTrace, b.trace as PlaygroundTrace)
  const wins = bestSummary(c, nameA, nameB)
  const fmt = (metric: string, v: number | null) => (v === null ? 'n/a' : metric === 'time' ? formatMs(v) : metric === 'cost' ? formatCost(v) : v.toLocaleString('en-US'))
  return (
    <div className="dc-card testlab-compare">
      <p className="sc-meta"><b>Comparison.</b> {wins.length ? wins.join('. ') + '.' : 'No clear winner.'} Sources in common: {c.shared} (only {nameA}: {c.onlyA}, only {nameB}: {c.onlyB}).</p>
      <div className="dc-table-wrap">
        <table className="dc-table">
          <thead><tr><th scope="col">Metric</th><th scope="col">{nameA}</th><th scope="col">{nameB}</th></tr></thead>
          <tbody>
            {c.rows.map((r) => (
              <tr key={r.metric}>
                <th scope="row">{r.label}</th>
                <td className={r.best === 'a' ? 'sc-row-best' : undefined}>{fmt(r.metric, r.a)}{r.best === 'a' && <span className="dc-tag dc-tag--ok"> best</span>}</td>
                <td className={r.best === 'b' ? 'sc-row-best' : undefined}>{fmt(r.metric, r.b)}{r.best === 'b' && <span className="dc-tag dc-tag--ok"> best</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
