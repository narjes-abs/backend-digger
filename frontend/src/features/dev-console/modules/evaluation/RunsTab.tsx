import { useEffect, useMemo, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import { Link, useSearchParams } from 'react-router-dom'
import { formatDateTime } from '../../../../api/dev-logic'
import { formatCost, formatMs, formatScore, shortModel } from '../../../../api/format'
import type { ModelPick, RegistryModel } from '../../../../api/dev-real'
import { BarChart, CheckChip, ConfirmDialog, Fold, NumberField, ScrollList, useShown } from '../../../../design-system'
import { QualityTrends } from './QualityTrends'
import { getRun } from './eval-api'
import { MODES } from './run-launcher'
import type { Part } from './run-launcher'
import { useRunLauncher } from './useRunLauncher'
import { useRunList } from './useRunList'
import {
  RAGAS_ALL, RAGAS_OPTIONAL, groupSummaryLabel, costParts, FREE_COLOR, llmColors, llmRoles, NO_MODEL, answerFormatOf, checkRates, configChips, formatCalls, formatTokens, keyMetrics,
  progressOf, rowMetricNames, runMetrics, toolsVerdict, toolsSummary, weakestQuestions,
} from './eval-logic'
import { GROUPS, METRICS, NOT_MEASURED, ROW_ONLY, metricInfo, metricLabel, metricStatus, targetText } from './metric-catalog'
import type { EvalRun, JudgeMode, RunRow } from './eval-types'

const JUDGE_MODES: { id: JudgeMode; label: string; help: string }[] = [
  { id: 'single', label: 'Custom prompt · 1 call', help: 'One LangChain prompt returns verdicts for claims, chunks and reference sentences; our code computes the same four scores. 1 judge call per question.' },
  { id: 'ragas', label: 'RAGAs library · 4 + 1 per chunk', help: 'The stock RAGAs metric classes, each with its own prompts: faithfulness 2, relevancy 1, recall 1, precision 1 per retrieved chunk. The reference method, and the most judge calls.' },
]
const K_OPTIONS = [3, 5, 8, 10, 15, 20]
const EFFORTS = [{ value: '', label: 'Model default' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]
const modelLabel = (m: RegistryModel) => (m.price_in == null || m.price_out == null ? m.label : `${m.label} ($${m.price_in.toFixed(2)} / $${m.price_out.toFixed(2)} per 1M)`)
type Step = { title: string; text: string }
const SIMPLE_STEPS: Step[] = [
  { title: 'Search', text: 'Finds the top chunks with the chosen retrieval mode.' },
  { title: 'Prompt', text: 'Puts the chunks in a fixed prompt: answer only from this context, cite the sources.' },
  { title: 'Answer', text: 'One model call writes the answer. No tools, no checks.' },
]
const AGENT_STEPS: Step[] = [
  { title: 'Guardrails', text: 'Checks the question first (length, what is allowed).' },
  { title: 'Query split', text: 'Rewrites a follow-up and splits a broad question into searches.' },
  { title: 'Tool pick', text: 'One model reply names every tool it needs (search, find an API, who owns it, suggest a missing API, up to the tool limit), or none for a greeting or off-domain question.' },
  { title: 'Tools in parallel', text: 'The named tools run at the same time in code (free). There is no second search round; only a CRAG retry searches again.' },
  { title: 'Structured answer', text: 'One more model call sees only the answer format and writes the answer from all tool results together, following the system prompt.' },
]
const ANSWERERS = [
  { id: 'simple_rag', title: 'simple_rag', steps: () => SIMPLE_STEPS },
  { id: 'agent_plain', title: 'agent (no CRAG)', steps: () => AGENT_STEPS },
  { id: 'agent_crag', title: 'agent + CRAG', steps: (retries: number): Step[] => [
    ...AGENT_STEPS.slice(0, 3),
    { title: 'Grade results', text: 'Drops weak hits before the model reads them.' },
    AGENT_STEPS[3],
    { title: 'Check and retry', text: `Checks the answer against the results; a weak one is retried with a new search (${retries === 1 ? '1 retry' : `${retries} retries`}, from the profile). The CRAG model rewrites the search queries and the answer.` },
  ] },
] as const
const metricNames = (group: string) => METRICS.filter((m) => m.group === group && !ROW_ONLY.has(m.name)).map((m) => m.label).join(', ')
/** One line under each metric group: what it scores. */
const GROUP_HELP: Record<string, string> = { retrieval: metricNames('retrieval'), ragas: metricNames('ragas'), tools: 'called the right tools' }

export function RunsTab() {
  const { runs, sorted, error, removeError, active, questions, runningId, selected, select, reload, started, remove } = useRunList()
  const [removeId, setRemoveId] = useState<string | null>(null)
  const page = useShown(sorted.length, 25)
  const done = useMemo(() => sorted.filter((r) => r.status === 'done'), [sorted])

  usePageContext({
    tab: 'runs',
    title: 'Runs',
    context: {
      runs: sorted.length,
      running: runningId,
      selected_run: selected ?? undefined,
      latest: sorted.slice(0, 3).map((r) => ({ label: r.label || r.run_id, status: r.status })),
      test_questions: questions,
      error: error || undefined,
    },
  })

  return (
    <>
      <NewRun questions={questions} busy={!!runningId} onStarted={started} />
      {active?.status === 'running' && <Progress run={active} />}
      {active?.status === 'failed' && <p className="eval-msg eval-msg--bad" role="alert">Run "{active.label || active.run_id}" failed{active.error ? `: ${active.error}` : '.'}</p>}

      {error && <p className="dc-card dc-error" role="alert">Could not load runs: {error} <button type="button" className="dc-btn dc-btn--sm" onClick={reload}>Retry</button></p>}
      {removeError && <p className="dc-card dc-error" role="alert">Could not remove the run: {removeError}</p>}
      <section className="dc-card" data-assist-id="eval-runs-table" aria-label="Runs" style={{ marginBottom: 16 }}>
        <div className="dc-card__head"><h2 className="dc-card__title">Runs</h2><span className="dc-faint">{sorted.length} runs</span></div>
        {!runs && !error && <p className="dc-empty" role="status">Loading...</p>}
        {runs && sorted.length === 0 && <p className="dc-empty">No runs yet. Start one above.</p>}
        {sorted.length > 0 && (
          <ScrollList label="Runs" moreCount={page.moreCount} onMore={page.more}>
            <table className="dc-table">
              <thead><tr><th scope="col">Label</th><th scope="col">Started</th><th scope="col">Config</th><th scope="col">Key metrics</th><th scope="col">Status</th><th scope="col"><span className="testlab-sr">Actions</span></th></tr></thead>
              <tbody>
                {sorted.slice(0, page.shown).map((r) => (
                  <tr key={r.run_id} data-assist-id={`eval-run-${r.run_id}`} className="eval-runrow" data-selected={r.run_id === selected}>
                    <td><b>{r.label || r.run_id}</b><div className="dc-faint eval-mono">{r.run_id}</div></td>
                    <td>{formatDateTime(r.started_at)}</td>
                    <td><div className="eval-chips">{configChips(r).map((c, i) => <span key={`${c}${i}`} className="dc-tag">{c}</span>)}<span className="dc-tag" title="Answer format">format {answerFormatOf(r)}</span></div></td>
                    <td>{keyMetrics(r).map((m) => <div key={m.name}>{metricLabel(m.name)} <MetricNum name={m.name} value={m.value} /></div>)}{checkRates(r.summary)?.map((c) => <div key={c.id}>{c.label} <b>{c.value}</b></div>)}</td>
                    <td><span className={`dc-tag ${r.status === 'done' ? 'dc-tag--ok' : r.status === 'failed' ? 'dc-tag--bad' : 'dc-tag--warn'}`}>{r.status}</span></td>
                    <td>
                      <div className="dc-row">
                        <button type="button" className="dc-btn dc-btn--sm" aria-pressed={r.run_id === selected} onClick={() => select(r.run_id === selected ? null : r.run_id)}>{r.run_id === selected ? 'Hide' : 'Open'}</button>
                        <button type="button" className="dc-btn dc-btn--sm" disabled={r.status === 'running'} aria-label={`Delete run ${r.label || r.run_id}`} onClick={() => setRemoveId(r.run_id)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollList>
        )}
      </section>

      {done.length > 0 && <div style={{ marginBottom: 16 }}><Fold title="Quality trends" open strong data-assist-id="eval-quality-trends"><QualityTrends runs={done} /></Fold></div>}

      {selected && <RunDetail key={selected} id={selected} />}
      <ConfirmDialog open={removeId !== null} title="Delete this run?" danger confirmLabel="Delete" onCancel={() => setRemoveId(null)} onConfirm={() => { const id = removeId; setRemoveId(null); if (id) void remove(id) }}>
        The run and its stored results are removed.
      </ConfirmDialog>
    </>
  )
}

/** A metric value with "–" and a tooltip when it was not measured. */
export function MetricNum({ name, value }: { name: string; value: number | null }) {
  if (value === null) return <span className="eval-faint-cell" title={NOT_MEASURED} tabIndex={0} aria-label={`${metricLabel(name)}: ${NOT_MEASURED}`}>–</span>
  return <b>{formatScore(value)}</b>
}

function Progress({ run }: { run: EvalRun }) {
  const p = progressOf(run)
  return (
    <div className="eval-progress" role="status" aria-live="polite">
      <div>Running "{run.label || run.run_id}": {run.total ? `${run.done ?? 0} of ${run.total} questions` : 'starting...'}</div>
      <div className="eval-progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)} aria-label="Run progress"><span style={{ width: `${Math.round(p * 100)}%` }} /></div>
    </div>
  )
}

function NewRun({ questions, busy, onStarted }: { questions: number; busy: boolean; onStarted: (id: string) => void }) {
  const [params] = useSearchParams()
  const { state, dispatch, submit, ok, answer: answerPick, judge: judgePick, profile } = useRunLauncher(params.get('profile') ?? '', busy, onStarted)
  const { modes, k, groups, ragasMetrics, answerer, crag, judgeMode, profileId, profiles, models, error: err, starting } = state
  const pick = (part: Part) => (part === 'answer' ? answerPick : judgePick)
  const setPick = (part: Part, field: keyof ModelPick, value: string) => dispatch({ type: 'pick', part, field, value })
  const attempts = Number(profile?.values.answer_max_attempts)
  const retries = Number.isFinite(attempts) && attempts >= 1 ? attempts - 1 : 1
  const answererKey = answerer === 'simple_rag' ? 'simple_rag' : crag ? 'agent_crag' : 'agent_plain'
  const answererSteps: Step[] = ANSWERERS.find((a) => a.id === answererKey)?.steps(retries) ?? []
  const cragUse = { model: String(profile?.values.llm_crag_model ?? ''), effort: String(profile?.values.llm_crag_effort ?? '') }
  const costs = costParts(questions, groups, modes.length, answerer, { answer: answerPick.model ? shortModel(answerPick.model) : undefined, judge: judgePick.model ? shortModel(judgePick.model) : undefined, judgeMode, crag, k, cragModel: cragUse.model ? shortModel(cragUse.model) : undefined, ragasMetrics })
  const roles = llmRoles({ answerer, crag, ragas: groups.includes('ragas'), answer: answerPick, judge: judgePick, cragModel: cragUse })
  const roleKey = (m?: string) => (m ? shortModel(m) : NO_MODEL)
  const llmKeys = [...new Set([...roles.map((r) => roleKey(r.model)), ...costs.flatMap((c) => (c.model ? [c.model] : []))])]
  const llmColor = llmColors(llmKeys)
  const efforts = Object.fromEntries(llmKeys.map((m) => [m, [...new Set(roles.filter((r) => roleKey(r.model) === m && r.effort).map((r) => r.effort))].join(', ')]))
  const profileModes = profile ? MODES.filter((m) => profile.values[`mode_${m}`] === true) : MODES

  return (
    <form className="dc-card eval-form" data-assist-id="eval-new-run" onSubmit={(e) => { void submit(e) }} aria-label="New run">
      <div className="dc-card__head"><h2 className="dc-card__title">New run</h2></div>
      <div className="eval-bento">
        <div className="eval-fieldset-tile eval-fieldset-tile--setup">
          {profiles.length > 0 && (
            <label className="dc-field">Profile
              <select className="dc-input" value={profileId} onChange={(e) => dispatch({ type: 'profile', id: e.target.value })}>
                <option value="">Active{profiles.find((p) => p.active) ? ` (${profiles.find((p) => p.active)?.name})` : ''}</option>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label className="dc-field">Retrieved chunks<select className="dc-input" value={k} onChange={(e) => dispatch({ type: 'k', k: Number(e.target.value) })}>{[...new Set([...K_OPTIONS, k])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          <fieldset className="eval-fieldset">
            <legend>Retrieval mode</legend>
            <div className="eval-seg" role="radiogroup" aria-label="Retrieval mode">
              {MODES.map((m) => (
                <label key={m} className="eval-seg__item" data-on={modes[0] === m || undefined} data-disabled={profileModes.includes(m) ? undefined : 'true'}>
                  <input type="radio" name="mode" checked={modes[0] === m} disabled={!profileModes.includes(m)} onChange={() => dispatch({ type: 'mode', mode: m })} />{m}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="dc-field">Max cost (USD)
            <NumberField value={state.maxCostUsd} onChange={(value) => dispatch({ type: 'maxCost', value })} min={0} step={0.01} placeholder="Default" aria-label="Max cost (USD)" />
            <span className="dc-faint">Stops the run when the spend reaches this. Empty uses the default cap.</span>
          </label>
        </div>

        <fieldset className="eval-fieldset-tile eval-fieldset-tile--answerer">
          <legend>Answerer</legend>
          <div className="eval-seg" role="radiogroup" aria-label="Answerer">
            {ANSWERERS.map((a) => (
              <label key={a.id} className="eval-seg__item" data-on={answererKey === a.id || undefined}>
                <input type="radio" name="answerer" checked={answererKey === a.id} onChange={() => dispatch({ type: 'answerer', answerer: a.id === 'simple_rag' ? 'simple_rag' : 'agent', crag: a.id === 'agent_crag' })} />{a.title}
              </label>
            ))}
          </div>
          <ol className="eval-flow" aria-live="polite">
            {answererSteps.map((st) => <li key={st.title}><span className="eval-flow__model">{st.title}</span><span className="dc-faint">{st.text}</span></li>)}
          </ol>
        </fieldset>

        {(['answer', 'judge'] as const).map((part) => {
          const v = pick(part)
          const off = part === 'judge' && !groups.includes('ragas')
          return (
            <div key={part} className={`eval-fieldset-tile eval-fieldset-tile--${part}`} data-disabled={off ? 'true' : undefined}>
              <span className="eval-opt__title">{part === 'answer' ? 'Answer model' : 'Judge model'}</span>
              <span className="dc-faint eval-opt__help">{part === 'answer' ? 'Writes the answers (simple_rag with RAGAs, or the agent).' : off ? 'Not used: RAGAs is off.' : 'Scores the answers with RAGAs.'}</span>
              <label className="dc-field">Model
                <select className="dc-input" value={v.model} onChange={(e) => setPick(part, 'model', e.target.value)} disabled={models.length === 0}>
                  {[...new Set([v.model, ...models.map((m) => m.id)])].filter(Boolean).map((id) => <option key={id} value={id}>{models.find((m) => m.id === id) ? modelLabel(models.find((m) => m.id === id) as RegistryModel) : id}</option>)}
                </select>
              </label>
              <div className="eval-pair">
                <label className="dc-field">Backup model
                  <select className="dc-input" value={v.backup} onChange={(e) => setPick(part, 'backup', e.target.value)} disabled={models.length === 0}>
                    {[...new Set([v.backup, ...models.map((m) => m.id)])].filter((id) => id && id !== v.model && id !== 'jev').map((id) => <option key={id} value={id}>{models.find((m) => m.id === id)?.label ?? id}</option>)}
                  </select>
                </label>
                <label className="dc-field">Reasoning effort
                  <select className="dc-input" value={v.effort} onChange={(e) => setPick(part, 'effort', e.target.value)}>
                    {EFFORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
              </div>
            </div>
          )
        })}

        <fieldset className="eval-fieldset-tile eval-fieldset-tile--metrics">
          <legend>Metric groups</legend>
          <details className="eval-drop">
            <summary>{groups.length ? GROUPS.filter((g) => groups.includes(g.id)).map((g) => groupSummaryLabel(g.id, ragasMetrics)).join(', ') : 'Choose metric groups'}</summary>
            <div className="eval-drop__menu">
              {GROUPS.map((g) => {
                const off = g.id === 'tools' && answerer !== 'agent'
                return (
                  <div key={g.id}>
                    <label className="eval-drop__item" data-disabled={off ? 'true' : undefined} title={off ? 'Tool metrics need an agent answerer' : undefined}>
                      <input type="checkbox" checked={groups.includes(g.id)} disabled={off} onChange={() => dispatch({ type: 'group', id: g.id })} />
                      <span><b>{g.id}</b>{off && <span className="dc-faint"> (agent only)</span>}<br /><span className="dc-faint">{GROUP_HELP[g.id]}</span></span>
                    </label>
                    {g.id === 'ragas' && RAGAS_ALL.map((name) => (
                      <label key={name} className="eval-drop__item eval-drop__item--sub" style={{ paddingLeft: 24 }} title={metricInfo(name)?.hint}>
                        <input type="checkbox" checked={groups.includes('ragas') && ragasMetrics.includes(name)} onChange={() => dispatch({ type: 'ragasMetric', name })} />
                        <span>{metricLabel(name)}{(RAGAS_OPTIONAL as readonly string[]).includes(name) && <span className="dc-faint"> (optional)</span>}<br /><span className="dc-faint">{metricInfo(name)?.hint}</span></span>
                      </label>
                    ))}
                  </div>
                )
              })}
            </div>
          </details>
          <ol className="eval-flow" aria-live="polite">
            {GROUPS.filter((g) => groups.includes(g.id)).map((g) => <li key={g.id}><span className="eval-flow__model">{g.id}</span><span className="dc-faint">{g.id === 'ragas' ? RAGAS_ALL.filter((m) => ragasMetrics.includes(m)).map(metricLabel).join(', ') : GROUP_HELP[g.id]}</span></li>)}
            {groups.length === 0 && <li><span className="dc-faint">Pick at least one group.</span></li>}
          </ol>
        </fieldset>

        <fieldset className="eval-fieldset-tile eval-fieldset-tile--judgemode" disabled={!groups.includes('ragas')}>
          <legend>Judge method</legend>
          <div className="eval-seg">
            {JUDGE_MODES.map((o) => (
              <label key={o.id} className="eval-seg__item" data-on={judgeMode === o.id || undefined}>
                <input type="radio" name="judge-mode" checked={judgeMode === o.id} onChange={() => dispatch({ type: 'judgeMode', mode: o.id })} />{o.label}
              </label>
            ))}
          </div>
          <p className="dc-faint" style={{ margin: 0, fontSize: 12 }}>{groups.includes('ragas') ? `${JUDGE_MODES.find((o) => o.id === judgeMode)?.help} Both give the same four metrics, so runs can be compared; Compare warns when the modes differ.` : 'Used only when the ragas group is ticked.'}</p>
        </fieldset>

        <aside className="eval-fieldset-tile eval-fieldset-tile--outline" aria-label="Which model does what">
          <span className="eval-opt__title">Who does what</span>
          {roles.length === 0 ? <p className="dc-faint" style={{ margin: 0 }}>No LLM calls: retrieval only.</p> : (
            <>
              <ul className="eval-legend" aria-label="LLMs used in this run">
                {llmKeys.map((m) => (
                  <li key={m}><span className="eval-dot" style={{ background: llmColor[m] }} aria-hidden="true" /><span className="eval-flow__model">{m}</span>{efforts[m] ? <span className="dc-faint"> · {efforts[m]}</span> : null}</li>
                ))}
                {costs.some((c) => !c.model) && <li><span className="eval-dot" style={{ background: FREE_COLOR }} aria-hidden="true" /><span className="eval-flow__model">free</span><span className="dc-faint"> · code, no model</span></li>}
              </ul>
              <ol className="eval-flow eval-flow--colored">
                {roles.map((r) => (
                  <li key={r.job} style={{ ['--dot' as string]: llmColor[roleKey(r.model)] }}><span>{r.job}</span></li>
                ))}
              </ol>
            </>
          )}
          <span className="eval-opt__title">Cost hint</span>
          <ol className="eval-flow eval-flow--colored">
            {questions === 0 ? <li><span className="dc-faint">The test set is empty.</span></li>
              : costs.length === 0 ? <li><span className="dc-faint">Pick at least one group.</span></li>
              : <>
                <li><span className="eval-flow__model">{questions} questions</span></li>
                {costs.map((c) => <li key={c.title} style={{ ['--dot' as string]: c.model ? llmColor[c.model] : FREE_COLOR }}><span className="eval-flow__model">{c.title}: {c.per} per question</span>{c.total && <span className="dc-faint">{c.total}</span>}</li>)}
              </>}
          </ol>
          <div className="eval-toolbar" style={{ margin: 0 }}>
            <button type="submit" className="dc-btn dc-btn--primary" disabled={!ok}>{starting ? 'Starting...' : busy ? 'A run is in progress' : 'Start run'}</button>
            {(modes.length === 0 || groups.length === 0) && <span className="dc-faint" role="status">Pick at least one mode and one group.</span>}
          </div>
          {err && <p className="eval-msg eval-msg--bad" role="alert" style={{ margin: 0 }}>Could not start the run: {err}</p>}
          {profile && (
            <div className="eval-attn" role="note">
              <strong>Profile "{profile.name}"</strong>
              <span>Supplies this run's retrieval, chunking, tool limit and CRAG model. Changes made on this form apply to this run only and never change the profile's configuration. <Link to={`/dev/pipeline?profile=${encodeURIComponent(profile.id)}`}>Edit the profile in Pipeline config</Link></span>
            </div>
          )}
        </aside>
      </div>
    </form>
  )
}

// ---------- run detail ----------

function RunDetail({ id }: { id: string }) {
  const [run, setRun] = useState<EvalRun>()
  const [error, setError] = useState('')
  useEffect(() => {
    let off = false
    getRun(id).then((r) => { if (!off) setRun(r) }, (e: unknown) => { if (!off) setError(e instanceof Error ? e.message : String(e)) })
    return () => { off = true }
  }, [id])
  if (error) return <p className="dc-card dc-error" role="alert">Could not load run {id}: {error}</p>
  if (!run) return <div className="dc-card dc-empty" role="status">Loading run...</div>
  const rows = run.rows ?? []
  const s = run.summary
  const metrics = runMetrics(s)
  const weak = weakestQuestions(run)
  const names = rowMetricNames(rows)
  return (
    <section className="dc-card" data-assist-id="eval-run-detail" aria-label={`Run ${run.label || run.run_id}`}>
      <div className="dc-card__head">
        <h2 className="dc-card__title">{run.label || run.run_id}</h2>
        <span className={`dc-tag ${run.status === 'done' ? 'dc-tag--ok' : run.status === 'failed' ? 'dc-tag--bad' : 'dc-tag--warn'}`}>{run.status}</span>
      </div>
      <div className="eval-chips" style={{ marginBottom: 8 }}>{configChips(run).map((c, i) => <span key={`${c}${i}`} className="dc-tag">{c}</span>)}<span className="dc-tag" title="Answer format">format {answerFormatOf(run)}</span>{run.config.chat_model && <span className="dc-tag">{run.config.chat_model}</span>}{run.config.judge_model && <span className="dc-tag">judge {run.config.judge_model}</span>}</div>
      {run.error && <p className="eval-msg eval-msg--bad" role="alert">{run.error}</p>}
      {!s && <p className="dc-muted">No summary yet.</p>}

      {s && (
        <>
          {GROUPS.filter((g) => metrics.some((m) => m.group === g.id)).map((g) => (
            <div key={g.id}>
              <h3 className="eval-group">{g.label}</h3>
              <div className="eval-tiles">
                {metrics.filter((m) => m.group === g.id).map((m) => (
                  <div key={m.name} className="eval-tile" data-assist-id={`eval-tile-${m.name.replace(/_/g, '-')}`} data-status={m.status ?? 'none'}>
                    <div className="eval-tile__label" title={metricInfo(m.name)?.hint}>{metricLabel(m.name)}</div>
                    <div className="eval-tile__value">{m.value === null ? <span className="eval-faint-cell" title={NOT_MEASURED} tabIndex={0} aria-label={`${metricLabel(m.name)}: ${NOT_MEASURED}`}>–</span> : formatScore(m.value)}</div>
                    <div className="eval-tile__state">{m.status ?? 'not measured'}</div>
                    <div className="eval-tile__target">{targetText(m.name)}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {checkRates(s) && (
            <div>
              <h3 className="eval-group">Answer check</h3>
              <div className="eval-tiles">
                {checkRates(s)?.map((c) => <div key={c.id} className="eval-tile" data-status="none"><div className="eval-tile__label">{c.label}</div><div className="eval-tile__value">{c.value}</div></div>)}
              </div>
            </div>
          )}
          <h3 className="eval-group">Cost and time</h3>
          <div className="eval-tiles">
            <div className="eval-tile" data-status="none"><div className="eval-tile__label">Cost</div><div className="eval-tile__value">{formatCost(s.cost_usd)}</div></div>
            <div className="eval-tile" data-status="none"><div className="eval-tile__label">Tokens</div><div className="eval-tile__value" style={{ fontSize: 15 }}>{formatTokens(s.tokens)}</div></div>
            <div className="eval-tile" data-status="none"><div className="eval-tile__label">Avg time per question</div><div className="eval-tile__value">{formatMs(s.ms_avg)}</div></div>
          </div>
        </>
      )}

      <h3 className="eval-group">Weakest questions</h3>
      {weak.length === 0 ? <p className="dc-muted">{rows.length ? 'Nothing to flag.' : 'No per-question results.'}</p> : (
        <ol className="eval-weak">
          {weak.map((w) => (
            <li key={w.id}>
              <span><b>{w.id}</b> {w.question}</span>
              <span className="dc-faint">{w.worst ? `lowest: ${metricLabel(w.worst.name)} ${formatScore(w.worst.value)}` : 'no measured metric'}{w.mean !== null ? `, mean ${formatScore(w.mean)}` : ''}</span>
            </li>
          ))}
        </ol>
      )}

      {rows.length > 0 && names.length > 0 && (
        <>
          <h3 className="eval-group">Per question</h3>
          <HeatTable rows={rows} names={names} />
          <MetricBars rows={rows} names={names} />
        </>
      )}

      {rows.length > 0 && (
        <details style={{ marginTop: 16 }}>
          <summary className="dc-btn dc-btn--sm" style={{ display: 'inline-flex' }}>Show details ({rows.length} questions)</summary>
          <div style={{ marginTop: 10 }}>{rows.map((r) => <QuestionRow key={r.question_id} row={r} />)}</div>
        </details>
      )}
    </section>
  )
}

function HeatTable({ rows, names }: { rows: RunRow[]; names: string[] }) {
  return (
    <div className="dc-table-wrap">
      <table className="dc-table eval-heat">
        <caption className="dc-faint" style={{ textAlign: 'left', padding: '0 12px 8px' }}>Green meets the target, amber is in between, red is a problem. "–" was not measured.</caption>
        <thead><tr><th scope="col">Question</th>{names.map((n) => <th key={n} scope="col" title={metricInfo(n)?.hint}>{metricLabel(n)}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.question_id}>
              <td><b>{r.question_id}</b> <span className="dc-faint">{r.question.length > 60 ? `${r.question.slice(0, 59)}…` : r.question}</span></td>
              {names.map((n) => {
                const v = r.metrics?.[n]
                const val = v === undefined ? null : v
                return val === null
                  ? <td key={n} data-status="none" title={NOT_MEASURED}>–</td>
                  : <td key={n} data-status={metricStatus(n, val) ?? 'none'}>{formatScore(val)}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Mean of each metric over the questions, as bars coloured by status. */
function MetricBars({ rows, names }: { rows: RunRow[]; names: string[] }) {
  const data = names.flatMap((n) => {
    const v = rows.map((r) => r.metrics?.[n]).filter((x): x is number => typeof x === 'number')
    if (v.length === 0) return []
    const mean = v.reduce((x, y) => x + y, 0) / v.length
    const st = metricStatus(n, mean)
    return [{ label: metricLabel(n), value: mean, tone: st === 'good' ? ('ok' as const) : st === 'bad' ? ('bad' as const) : ('warn' as const) }]
  })
  if (data.length === 0) return null
  return <div style={{ marginTop: 12 }}><BarChart title="Mean of each metric over all questions" orientation="horizontal" data={data} valueFormat={formatScore} /></div>
}

/** Called against expected tools of one question (agent runs); folded so the page stays short. */
function ToolCalls({ tools }: { tools: NonNullable<RunRow['tools']> }) {
  const verdict = toolsVerdict(tools)
  const called = formatCalls(tools.called)
  return (
    <details className="eval-tools">
      <summary><b>Tool calls</b>: {called.length} called, expected {toolsSummary(tools.expected)}{verdict ? ` (${verdict})` : ''}</summary>
      <div className="eval-tools__cols">
        <div><h4>Called</h4>{called.length === 0 ? <p className="dc-faint">no tool called</p> : <ul>{called.map((c, i) => <li key={i} className="eval-mono">{c}</li>)}</ul>}</div>
        <div><h4>Expected</h4>{tools.expected === null ? <p className="dc-faint">not checked</p> : tools.expected.length === 0 ? <p className="dc-faint">no tool</p> : <ul>{formatCalls(tools.expected).map((c, i) => <li key={i} className="eval-mono">{c}</li>)}</ul>}</div>
      </div>
    </details>
  )
}

function QuestionRow({ row }: { row: RunRow }) {
  const notes = Object.entries(row.judge_notes ?? {}).filter(([, v]) => v)
  return (
    <details className="eval-qrow">
      <summary>{row.question_id}: {row.question}{row.error ? ' (error)' : ''}{row.answer_check && <> <CheckChip status={row.answer_check.status} /></>}</summary>
      <div className="eval-qrow__body">
        {row.error && <p className="eval-msg eval-msg--bad" role="alert">{row.error}</p>}
        <div><h4>Answer</h4><p>{row.answer ?? <span className="dc-faint">no answer</span>}</p></div>
        {row.answer_check && <p><b>Answer check:</b> <CheckChip status={row.answer_check.status} /> {row.answer_check.attempts} attempt{row.answer_check.attempts === 1 ? '' : 's'}{row.answer_check.reasons.length > 0 && `, reasons: ${row.answer_check.reasons.join(', ')}`}</p>}
        {row.tools && <ToolCalls tools={row.tools} />}
        <div>
          <h4>Retrieved chunks ({row.retrieved?.length ?? 0})</h4>
          {(row.retrieved?.length ?? 0) === 0 ? <p className="dc-faint">none</p> : (
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Score</th><th scope="col">Source</th><th scope="col">Location</th><th scope="col">API</th></tr></thead>
                <tbody>{row.retrieved?.map((c, i) => <tr key={`${c.id}${i}`}><td>{formatScore(c.score)}</td><td>{c.source ?? ''}</td><td className="eval-mono">{c.location ?? ''}</td><td className="eval-mono">{c.api_key ?? ''}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
        {notes.length > 0 && <div><h4>Judge notes</h4>{notes.map(([k, v]) => <p key={k}><b>{metricLabel(k)}:</b> {v}</p>)}</div>}
        <p className="dc-faint">{formatMs(row.ms)}</p>
      </div>
    </details>
  )
}
