import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { formatDateTime } from '../../../../api/dev-logic'
import { diffValues } from '../../../../components/forms'
import { usePageContext } from '../../assistant/page-context'
import { realSettingLabels } from '../pipeline/profile-api'
import { compareRuns, listRuns } from './eval-api'
import { ManyCompare } from './ManyCompare'
import {
  PAIR_TITLE, formatMismatchText, defaultPair, resolveRunAlias, withPair,
} from './eval-logic'
import { deltaDirection, deltaOf, formatFlipped, formatMetricDelta, groupCompare, pairWinnerLabel, verdictLine, winnerOf } from './compare-engine'
import { groupLabel, lowerIsBetter, metricInfo, metricLabel } from './metric-catalog'
import { PairedBars } from '../../../../design-system'
import { MetricNum } from './RunsTab'
import type { CompareResult, EvalRun } from './eval-types'

export function CompareTab() {
  const [params, setParams] = useSearchParams()
  const [runs, setRuns] = useState<EvalRun[]>()
  const [error, setError] = useState('')
  // `?a=&b=` links (the assistant, "Compare two in detail") open the two-run view
  const [mode, setMode] = useState<'many' | 'pair'>(params.has('a') || params.has('b') ? 'pair' : 'many')
  const reload = useCallback(() => { listRuns().then(setRuns, (e: unknown) => setError(e instanceof Error ? e.message : String(e))) }, [])
  useEffect(() => { reload() }, [reload])
  const goPair = (a: string, b: string) => { setParams((prev) => withPair(prev, a, b), { replace: true }); setMode('pair') }
  if (error) return <p className="dc-card dc-error" role="alert">Could not load runs: {error}</p>
  if (!runs) return <div className="dc-card dc-empty" role="status">Loading...</div>
  return (
    <>
      <div className="eval-toolbar" role="group" aria-label="Compare view">
        <button type="button" className="dc-btn" aria-pressed={mode === 'many'} onClick={() => setMode('many')}>Find the winner</button>
        <button type="button" className="dc-btn" aria-pressed={mode === 'pair'} onClick={() => setMode('pair')}>Compare two in detail</button>
      </div>
      {mode === 'many' ? <ManyCompare runs={runs} onPair={goPair} onDeleted={reload} /> : <PairCompare runs={runs} />}
    </>
  )
}

function PairCompare({ runs }: { runs: EvalRun[] }) {
  const [params, setParams] = useSearchParams()
  const [result, setResult] = useState<CompareResult>()
  const [cmpError, setCmpError] = useState('')
  const [loading, setLoading] = useState(false)

  const done = useMemo(() => [...(runs ?? [])].filter((r) => r.status === 'done').sort((a, b) => b.started_at.localeCompare(a.started_at)), [runs])
  const pair = useMemo(() => defaultPair(done), [done])
  const rawA = params.get('a')
  const rawB = params.get('b')
  const aliased = rawA === 'latest' || rawA === 'previous' || rawB === 'latest' || rawB === 'previous'
  // `a=latest&b=previous` (from the assistant) become run ids, in the URL too
  const a = (aliased ? resolveRunAlias(rawA, done) : rawA) ?? pair?.[0] ?? ''
  const b = (aliased ? resolveRunAlias(rawB, done) : rawB) ?? pair?.[1] ?? ''
  useEffect(() => {
    if (!aliased || !runs || !a || !b) return
    setParams((p) => { const n = new URLSearchParams(p); n.set('a', a); n.set('b', b); return n }, { replace: true })
  }, [aliased, runs, a, b, setParams])

  useEffect(() => {
    if (!a || !b) return
    let off = false
    setLoading(true)
    setCmpError('')
    compareRuns(a, b).then((r) => { if (!off) setResult(r) }, (e: unknown) => { if (!off) { setResult(undefined); setCmpError(e instanceof Error ? e.message : String(e)) } }).finally(() => { if (!off) setLoading(false) })
    return () => { off = true }
  }, [a, b])

  const set = (k: 'a' | 'b', v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set('a', a); n.set('b', b); n.set(k, v); return n }, { replace: true })

  const labelOf = (id: string) => { const r = done.find((x) => x.run_id === id); return r ? (r.label || r.run_id) : id }
  usePageContext({
    tab: 'compare',
    title: 'Compare two runs in detail',
    context: {
      run_a: a ? labelOf(a) : undefined,
      run_b: b ? labelOf(b) : undefined,
      finished_runs: done.length,
      verdict: result && a !== b ? verdictLine(result.metrics, labelOf(a), labelOf(b), result.verdict) : undefined,
      metrics: result && a !== b ? result.metrics.slice(0, 12).map((m) => ({ metric: metricLabel(m.name), a: m.a, b: m.b, winner: winnerOf(m) })) : undefined,
      flipped_questions: result?.flipped.length,
      error: cmpError || undefined,
    },
  })

  if (done.length < 2) return <p className="dc-empty">Compare needs two finished runs. Finished: {done.length}. Start another one in the Runs tab.</p>

  const name = (id: string) => { const r = done.find((x) => x.run_id === id); return r ? (r.label || r.run_id) : id }
  const opt = (r: EvalRun) => <option key={r.run_id} value={r.run_id}>{r.label || r.run_id} ({formatDateTime(r.started_at)})</option>
  return (
    <>
      <h2 className="eval-cmp__title">{PAIR_TITLE}</h2>
      <div className="eval-toolbar">
        <label className="dc-field" data-assist-id="eval-run-a">Run A (baseline)<select className="dc-input" value={a} onChange={(e) => set('a', e.target.value)}>{done.map(opt)}</select></label>
        <label className="dc-field" data-assist-id="eval-run-b">Run B (candidate)<select className="dc-input" value={b} onChange={(e) => set('b', e.target.value)}>{done.map(opt)}</select></label>
      </div>
      {a === b && <p className="eval-msg" role="status">Pick two different runs.</p>}
      <div role="status" aria-live="polite">{loading && <p className="dc-muted">Comparing...</p>}</div>
      {cmpError && <p className="dc-card dc-error" role="alert">Could not compare: {cmpError}</p>}
      {result && a !== b && <Result r={result} nameA={name(a)} nameB={name(b)} />}
    </>
  )
}

/** "A: profile X vs B: profile Y" and the settings that differ, above the metric tables. */
function ProfileDiff({ r }: { r: CompareResult }) {
  const [labels, setLabels] = useState<Map<string, string>>(new Map())
  useEffect(() => { void realSettingLabels().then(setLabels) }, [])
  const pa = r.a.config.profile
  const pb = r.b.config.profile
  if (!pa || !pb) return <p className="eval-note" role="status">At least one of these runs has no profile recorded (it ran before profiles existed), so the settings cannot be compared.</p>
  const diff = diffValues(pa.values, pb.values)
  const show = (v: unknown) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : v === '' ? '(default)' : String(v ?? '(not set)'))
  return (
    <section className="dc-card" data-assist-id="eval-profile-diff" aria-label="Profile differences" style={{ marginBottom: 16 }}>
      <div className="dc-card__head">
        <h2 className="dc-card__title">A: profile {pa.name} vs B: profile {pb.name}</h2>
        <span className={`dc-tag${diff.length ? ' dc-tag--warn' : ' dc-tag--ok'}`}>{diff.length ? `${diff.length} setting${diff.length === 1 ? '' : 's'} differ` : 'same settings'}</span>
      </div>
      {diff.length === 0 ? <p className="dc-muted" style={{ margin: 0 }}>Both runs used the same settings, so differences in the metrics come from chance or from the data.</p> : (
        <div className="dc-table-wrap">
          <table className="dc-table">
            <thead><tr><th scope="col">Setting</th><th scope="col">A: {pa.name}</th><th scope="col">B: {pb.name}</th></tr></thead>
            <tbody>{diff.map((d) => <tr key={d.key}><th scope="row">{labels.get(d.key) ?? d.key}</th><td className="eval-mono">{show(d.left)}</td><td className="eval-mono">{show(d.right)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Result({ r, nameA, nameB }: { r: CompareResult; nameA: string; nameB: string }) {
  const groups = groupCompare(r.metrics)
  const mismatch = formatMismatchText(r)
  const questions = useMemo(() => {
    const m: Record<string, string> = {}
    for (const row of [...(r.a.rows ?? []), ...(r.b.rows ?? [])]) m[row.question_id] = row.question
    return m
  }, [r])
  return (
    <>
      <p className="eval-verdict" data-assist-id="eval-verdict" role="status">{verdictLine(r.metrics, nameA, nameB, r.verdict)}</p>
      {mismatch && <p className="eval-msg eval-msg--warn" role="alert">{mismatch}</p>}
      {r.note && <p className="eval-note" role="status">{r.note}</p>}
      <ProfileDiff r={r} />
      {groups.length === 0 && <p className="dc-muted">No metrics to compare.</p>}
      {groups.map((g) => (
        <section key={g.group} className="dc-card" data-assist-id={`eval-metrics-${g.group}`} aria-label={`${groupLabel(g.group)} metrics`} style={{ marginBottom: 16 }}>
          <div className="dc-card__head"><h2 className="dc-card__title">{groupLabel(g.group)}</h2></div>
          <div className="dc-table-wrap">
            <table className="dc-table">
              <thead><tr><th scope="col">Metric</th><th scope="col" className="eval-num">A: {nameA}</th><th scope="col" className="eval-num">B: {nameB}</th><th scope="col" className="eval-num">Δ (B − A)</th><th scope="col">Winner</th></tr></thead>
              <tbody>
                {g.metrics.map((m) => {
                  const w = winnerOf(m)
                  const d = m.delta ?? deltaOf(m.a, m.b)
                  const dir = deltaDirection(d, lowerIsBetter(m.name))
                  return (
                    <tr key={m.name} data-assist-id={`eval-metric-${m.name.replace(/_/g, '-')}`} className={w === 'a' || w === 'b' ? 'eval-win' : undefined}>
                      <th scope="row" title={metricInfo(m.name)?.hint}>{metricLabel(m.name)}</th>
                      <td className="eval-num"><MetricNum name={m.name} value={m.a} /></td>
                      <td className="eval-num"><MetricNum name={m.name} value={m.b} /></td>
                      <td className={`eval-num eval-delta--${dir}`}>{d === null ? <span className="eval-faint-cell" title="not measured in this run">–</span> : formatMetricDelta(d)}</td>
                      <td>{w === 'a' || w === 'b' ? <span className="dc-tag dc-tag--ok">{pairWinnerLabel(w, nameA, nameB)}</span> : <span className="dc-faint">{pairWinnerLabel(w, nameA, nameB)}</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {g.group === 'tools' && <p className="eval-note" style={{ margin: '8px 0 0' }}>Tools metrics exist only for agent runs: a run without the agent shows "–". Average tool calls is lower-is-better and is left out of the chart (not on a 0 to 1 scale).</p>}
          <div style={{ marginTop: 12 }}>
            <PairedBars title={`${groupLabel(g.group)}: ${nameA} against ${nameB}`} nameA={nameA} nameB={nameB} items={g.metrics.filter((m) => !lowerIsBetter(m.name)).map((m) => ({ label: metricLabel(m.name), a: m.a, b: m.b }))} />
          </div>
        </section>
      ))}
      <details className="dc-card" data-assist-id="eval-flipped">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Questions that flipped ({r.flipped.length})</summary>
        {r.flipped.length === 0 ? <p className="dc-muted">No question changed between the two runs.</p> : (
          <ul className="eval-weak" style={{ marginTop: 10 }}>
            {r.flipped.map((f, i) => {
              const t = formatFlipped(f, questions)
              return <li key={`${f.question_id}${f.metric}${i}`}><span className={`eval-delta--${t.direction}`}>{t.text}</span></li>
            })}
          </ul>
        )}
      </details>
      <p className="eval-note" style={{ marginTop: 12 }}>All metrics run from 0 to 1, higher is better. "–" was not measured in that run.</p>
    </>
  )
}
