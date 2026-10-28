import { useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { FormEvent } from 'react'
import type { Profile } from '../../../../api/dev-types'
import { createHttpClient } from '../../../../api/client'
import { DEV_API_URL, getRetrievalConfig } from '../../../../api/dev-real'
import { useDevClient } from '../../context'
import { RawLogLink } from '../../components'
import { formatMs } from './lab-logic'
import { FIRST_LINE } from '../../../chat-page/progress-logic'
import { bestSummary, checkSummary, compareTraces, foldEvents, formatCost, pricingFromConfig, traceFromMock } from './playground-logic'
import type { PlaygroundTrace, Pricing, TimedEvent, TraceResultItem, TraceSourceItem } from './playground-logic'
import { CheckChip, Fold, ScrollList, StageStrip, Tile, TileGrid, tileAt } from '../../../../design-system'
import type { ListColumn } from '../../../../design-system'
import { AnswerBubble, ProgressLines } from '../../../chat-page/AnswerBubble'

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

export function Playground({ profiles, profileId, onProfile, active }: { profiles: Profile[]; profileId: string; onProfile: (id: string) => void; active: boolean }) {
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
          patch(id, key, { profileId: pid, state: 'done', offline: true, trace: traceFromMock(m.answer, m.trace, pricing, m.structured) })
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
  usePageContext(!active ? null : {
    tab: '',
    title: 'Playground (profile)',
    context: { mode: 'profile', profile: nameOf(profileId), compare_with: compare ? nameOf(otherId) : undefined, questions_asked: items.length, last_question: lastItem?.question, last_a: sideSummary(lastItem?.a), last_b: sideSummary(lastItem?.b) },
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
                    <AnswerCard side={i.a} name={nameOf(i.a.profileId)} open={last} showName />
                    <AnswerCard side={i.b} name={nameOf(i.b.profileId)} open={last} showName />
                  </div>
                  {i.a.trace && i.b.trace && i.a.state === 'done' && i.b.state === 'done' && <CompareRow a={i.a} b={i.b} nameA={nameOf(i.a.profileId)} nameB={nameOf(i.b.profileId)} />}
                </>
              ) : <AnswerCard side={i.a} name={nameOf(i.a.profileId)} open={last} showName={false} />}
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

function AnswerCard({ side, name, open, showName }: { side: Side; name: string; open: boolean; showName: boolean }) {
  const t = side.trace
  const waiting = side.state === 'running' && !t?.answer && !t?.structured
  return (
    <div className="testlab-answer">
      {(showName || side.offline) && <p className="testlab-meta">{showName && <>Profile "{name}"</>}{side.offline ? `${showName ? ' - ' : ''}offline sample (backend not reachable)` : ''}</p>}
      {waiting && <p className="bubble bubble--assistant"><ProgressLines lines={t?.progress ?? [FIRST_LINE]} /></p>}
      {t?.structured ? <AnswerBubble answer={t.structured} /> : t?.answer && <p className="testlab-bubble testlab-bubble--a">{t.answer}</p>}
      {(side.failure || t?.error) && <p className="dc-error" role="alert">{side.failure ?? t?.error}</p>}
      {t && <Trace t={t} running={side.state === 'running'} open={open && side.state === 'done' && !!t.noGoodMatch} />}
    </div>
  )
}

const SOURCE_COLUMNS: ListColumn<TraceSourceItem>[] = [
  { key: 'score', header: 'Score', width: 56, cell: (s) => s.score.toFixed(2) },
  { key: 'source', header: 'Source', cell: (s) => s.source },
  { key: 'location', header: 'Location', cell: (s) => <span className="dc-mono">{s.location}</span> },
]
const RESULT_COLUMNS: ListColumn<TraceResultItem & { n: number }>[] = [
  { key: 'api', header: 'API', cell: (r) => <strong>{r.api_key}</strong> },
  { key: 'group', header: 'Group', cell: (r) => <span className="dc-faint">{r.group}</span> },
]

/** The debug trace as a dense grid: timeline with the answer check in its head, tool calls in one line each, sources and results side by side. Every field stays reachable. */
function Trace({ t, open, running }: { t: PlaygroundTrace; open: boolean; running: boolean }) {
  const stages = t.stages.map((s, i) => ({ id: `${s.stage}-${i}`, label: s.label, status: 'done' as const, detail: formatMs(s.ms) }))
  const results = t.results.map((r, n) => ({ ...r, n }))
  return (
    <Fold boxed data-assist-id="playground-trace" open={open} title={<>Debug trace: {formatMs(t.totalMs)}{running ? '...' : ''}, {t.tools.length} {t.tools.length === 1 ? 'tool' : 'tools'}, {t.sources.length} {t.sources.length === 1 ? 'source' : 'sources'}, {t.inputTokens.toLocaleString('en-US')} in / {t.outputTokens.toLocaleString('en-US')} out tokens, {t.cost === null ? 'cost n/a' : formatCost(t.cost)}{t.model ? ` (${t.model})` : ''}{t.noGoodMatch && <> <span className="dc-tag dc-tag--warn">No good match</span></>}</>}>
      <div className="testlab-trace__body">
        <TileGrid mode="spans">
          {(stages.length > 0 || t.check) && (
            <Tile
              className="testlab-tile"
              title="Timeline"
              style={tileAt(1, 12)}
              actions={t.check && <p className="testlab-meta testlab-check" aria-label="Answer check"><CheckChip status={t.check.status} /> {checkSummary(t.check)}</p>}
            >
              {stages.length > 0 && <StageStrip stages={stages} title="Timeline" desc="Time spent in each stage of this answer" />}
            </Tile>
          )}
          <Tile
            className="testlab-tile"
            title={`Tool calls (${t.tools.length})`}
            style={tileAt(1, 12)}
            actions={t.tools.length > 0 && <span className="testlab-meta"><RawLogLink log={{ area: 'agent' }}>Open agent log</RawLogLink></span>}
          >
            {t.tools.length === 0 && <p className="dc-muted testlab-none">No tool was called.</p>}
            {t.tools.map((x) => (
              <div key={x.call_id} className="testlab-tool">
                <div className="dc-row">
                  <strong>{x.name}</strong>
                  <span className={`dc-tag ${x.ok === null ? '' : x.ok ? 'dc-tag--ok' : 'dc-tag--bad'}`}>{x.ok === null ? 'running' : x.ok ? 'ok' : 'failed'}</span>
                  {x.ms !== null && <span className="dc-faint">{formatMs(x.ms)}</span>}
                  {x.resultSize !== null && <span className="dc-faint">{x.resultSize.toLocaleString('en-US')} chars</span>}
                </div>
                <Fold title="Arguments and result">
                  <pre className="dc-code testlab-code">{JSON.stringify(x.args, null, 2)}</pre>
                  {x.result && <pre className="dc-code testlab-code">{JSON.stringify(x.result, null, 2)}</pre>}
                </Fold>
              </div>
            ))}
          </Tile>
          {t.sources.length > 0 && (
            <Tile
              className="testlab-tile"
              title={`Retrieved sources (${t.sources.length})`}
              style={tileAt(1, t.results.length > 0 ? 7 : 12)}
              actions={<span className="testlab-meta"><RawLogLink log={{ area: 'retrieval' }}>Open retrieval log</RawLogLink></span>}
            >
              <ScrollList label="Retrieved sources" rows={t.sources} columns={SOURCE_COLUMNS} rowKey={(s) => s.id} page={5} height={168} />
            </Tile>
          )}
          {t.results.length > 0 && (
            <Tile className="testlab-tile" title={`Results (${t.results.length})`} style={tileAt(t.sources.length > 0 ? 8 : 1, t.sources.length > 0 ? 5 : 12)}>
              <ScrollList label="Results" rows={results} columns={RESULT_COLUMNS} rowKey={(r) => r.n} page={5} height={168} />
            </Tile>
          )}
        </TileGrid>
      </div>
    </Fold>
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
