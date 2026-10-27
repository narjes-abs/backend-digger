import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDateTime } from '../../../../api/dev-logic'
import { usePageContext } from '../../assistant/page-context'
import { compareMany, deleteRun } from './eval-api'
import { formatCost, metricLabel, MANY_TITLE, savedRunsLabel } from './eval-logic'
import { UseConfigTile } from './UseConfigTile'
import { RunLines } from './EvalCharts'
import { PhaseRadars, ValuesTable } from './PhaseRadars'
import { boxesOf } from './CompareCharts'
import { evaluateCompare, resultFor } from './compare-rules'
import { Callout, DeleteLink, Tile, TileGrid, tileAt } from '../../../../design-system'
import {
  MAX_RUNS, MIN_RUNS, bestLine, canCompare, runMetricsText, finishedRuns, lastN, pairParams, pct, runModel, runName, runsForTestset, sortRuns, testsetOptions, toggleId, winnerSummary,
} from './multi-compare'
import type { WinMode } from './multi-compare'
import type { CompareManyResult, EvalRun } from './eval-types'

/** Warning kinds the backend reports besides the ones `compare-rules` words itself (different test sets or judges, few questions). */
const BACKEND_WARN_KINDS: Record<string, string> = { format_differs: 'Different answer format', judge_mode_differs: 'Different judging method' }

export function ManyCompare({ runs, onPair, onDeleted }: { runs: EvalRun[]; onPair: (a: string, b: string) => void; onDeleted: () => void }) {
  const done = useMemo(() => finishedRuns(runs), [runs])
  const sets = useMemo(() => testsetOptions(done), [done])
  const [testset, setTestset] = useState(sets[0] ?? '')
  const visible = useMemo(() => runsForTestset(done, testset), [done, testset])
  const [selected, setSelected] = useState<string[]>(() => lastN(runsForTestset(done, sets[0] ?? ''), 3))
  const [n, setN] = useState(3)
  const [result, setResult] = useState<CompareManyResult>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const pair = pairParams(selected, done)
  const req = useRef(0)
  // runs refreshed: re-derive the test set and selection when the current ones are gone
  useEffect(() => {
    if (sets.includes(testset) && selected.every((id) => done.some((r) => r.run_id === id))) return
    const t = sets[0] ?? ''
    setTestset(t); changeSelection(lastN(runsForTestset(done, t), n))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done])
  const changeSelection = (next: string[]) => { req.current++; setResult(undefined); setError(''); setLoading(false); setSelected(next) }
  const pickTestset = (t: string) => { setTestset(t); changeSelection(lastN(runsForTestset(done, t), n)) }
  // "Compare without run X": drop the run from the selection and compare again
  const dropRun = (runId: string) => { const next = selected.filter((x) => x !== runId); changeSelection(next); run(next) }
  const pickLast = (k: number) => { setN(k); changeSelection(lastN(visible, k)) }
  const remove = (id: string) => {
    setDeleting(true); setError('')
    deleteRun(id).then(() => { onDeleted() }, (e: unknown) => setError(`Could not delete: ${e instanceof Error ? e.message : String(e)}`)).finally(() => setDeleting(false))
  }
  const run = (ids: string[] = selected) => {
    const id = ++req.current
    setLoading(true); setError(''); setResult(undefined)
    compareMany(ids).then((r) => { if (id === req.current) setResult(r) }, (e: unknown) => { if (id === req.current) setError(e instanceof Error ? e.message : String(e)) }).finally(() => { if (id === req.current) setLoading(false) })
  }

  usePageContext({
    tab: 'compare',
    title: 'Compare runs: find the winner',
    context: {
      finished_runs: done.length,
      selected_runs: selected.length,
      winner: result ? (result.runs.find((r) => r.run_id === result.winner)?.label ?? 'none passes all metrics') : undefined,
      error: error || undefined,
    },
  })

  if (done.length < MIN_RUNS) return <p className="dc-empty">Compare needs at least two finished runs. Finished: {done.length}. Start more in the Runs tab.</p>
  return (
    <div className="eval-cmp">
      <h2 className="eval-cmp__title">{MANY_TITLE}</h2>
      <TileGrid mode="spans" className="eval-cmp-grid">
        <Tile className="eval-stack" title={savedRunsLabel(visible.length)} titleId="eval-pick-title" actions={<span className="dc-tag">{selected.length} selected (2 to {MAX_RUNS})</span>} style={result ? tileAt(1, 7, 2) : undefined}>
          <div className="eval-toolbar">
            <label className="dc-field">Test set<select className="dc-input" value={testset} onChange={(e) => pickTestset(e.target.value)}>{sets.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
            <label className="dc-field">Last N runs<select className="dc-input" value={n} onChange={(e) => pickLast(Number(e.target.value))}>{Array.from({ length: MAX_RUNS - MIN_RUNS + 1 }, (_, i) => i + MIN_RUNS).map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          </div>
          {visible.length === 0 ? <p className="dc-muted">No finished runs for this test set.</p> : (
            <ul className="eval-pick" aria-label="Finished runs">
              {visible.map((r) => (
                <li key={r.run_id} data-selected={selected.includes(r.run_id)}>
                  <label>
                    <span><input type="checkbox" checked={selected.includes(r.run_id)} onChange={() => changeSelection(toggleId(selected, r.run_id))} /> <b>{r.label || r.run_id}</b></span>
                    <span className="eval-pick__meta">judge: {r.config.judge_model || 'none'} · {formatDateTime(r.started_at)} · {r.rows?.length ?? r.total ?? '?'} questions</span>
                  </label>
                  <DeleteLink name={r.label || r.run_id} noun="run" busy={deleting} onConfirm={() => remove(r.run_id)} className="eval-pick__del" />
                </li>
              ))}
            </ul>
          )}
          <div className="eval-toolbar">
            <button type="button" className="dc-btn" disabled={!canCompare(selected) || loading} onClick={() => run()}>{loading ? 'Comparing...' : `Compare ${selected.length} runs`}</button>
            {pair && <button type="button" className="dc-btn" onClick={() => onPair(pair.a, pair.b)}>Compare these two in detail</button>}
          </div>
          <div role="status" aria-live="polite">{loading && <p className="dc-muted" style={{ margin: 0 }}>Comparing...</p>}</div>
          {error && <p className="dc-error" role="alert" style={{ margin: 0 }}>Could not compare: {error}</p>}
        </Tile>
        {result && <ManyResult r={result} runs={done} onDrop={dropRun} />}
      </TileGrid>
    </div>
  )
}

/** Warning kinds `compare-rules` words itself; the backend's copies of them are not shown twice. */
const RULE_KINDS = new Set(['testset_differs', 'judge_differs', 'too_few_questions'])

/** Winner tile, "Use this config" tile (grid children of the compare puzzle) and the full-width chart and table. Everything is scored by `compare-rules`, not by the backend's overall. */
export function ManyResult({ r: raw, runs = [], onDrop }: { r: CompareManyResult; runs?: EvalRun[]; onDrop?: (runId: string) => void }) {
  // the winner follows the win type chosen in the chart's side panel, so the tile, the best line and the chart always agree
  const [mode, setMode] = useState<WinMode>('top')
  const o = useMemo(() => evaluateCompare(raw.runs), [raw.runs])
  const r = useMemo(() => resultFor({ runs: raw.runs, warnings: raw.warnings.filter((w) => !RULE_KINDS.has(w.kind)) }, o.axes, mode), [raw, o.axes, mode])
  const sorted = useMemo(() => sortRuns(r), [r])
  const { winner, closest } = winnerSummary(r)
  const shown = o.axes.length ? winner ?? closest : null
  const n = o.axes.length
  const separate = o.separate
  const hasSeparate = Object.values(separate).some((s) => s.length)
  return (
    <>
      <Tile className={`eval-stack eval-winner${winner ? '' : ' eval-winner--none'}`} aria-label="Winner" style={tileAt(8, 5)}>
        {winner ? (
          <>
            <span className="eval-winner__title">🏆 {runName(winner)}</span>
            <span className="eval-winner__meta">{runModel(winner)} · {o.overallLabel} {pct(winner.overall)} · {formatCost(winner.cost_per_question)} per question · passes all metrics</span>
          </>
        ) : n === 0 ? (
          <>
            <span className="eval-winner__title">No winner</span>
            <span className="eval-winner__meta">These runs share no metric, so they cannot be ranked. Each run's own values are listed below.</span>
          </>
        ) : (
          <>
            <span className="eval-winner__title">No run passes all metrics</span>
            {shown && <span className="eval-winner__meta">Best overall: {runName(shown)} ({runModel(shown)}), {o.overallLabel} {pct(shown.overall)}{shown.bad_metrics.length ? `, below target on ${shown.bad_metrics.map(metricLabel).join(', ')}` : ''}</span>}
          </>
        )}
        {n > 0 && <p className="eval-winner__best" data-assist-id="eval-best-line" role="status">{o.winnerLabel}: {bestLine(r)}</p>}
      </Tile>
      <UseConfigTile run={runs.find((x) => x.run_id === shown?.run_id)} runName={shown ? runName(shown) : ''} hasWinner={!!winner} />
      {o.suggestion && (
        <Callout tone="info" role="status" actions={onDrop && <button type="button" className="dc-btn" onClick={() => onDrop(o.suggestion!.runId)}>{o.suggestion.text}</button>}>
          <b>Only {n} shared metric{n === 1 ? '' : 's'}.</b> {o.suggestion.runName} is {o.notComparable[o.suggestion.runId]}.
        </Callout>
      )}
      {(o.warnings.length > 0 || r.warnings.length > 0) && (
        <Callout role="alert">
          <ul className="eval-weak">
            {o.warnings.map((w) => <li key={w.kind}>{w.text}</li>)}
            {r.warnings.map((w, i) => <li key={`b${i}`}><b>{BACKEND_WARN_KINDS[w.kind] ?? w.kind}:</b> {w.text}</li>)}
          </ul>
        </Callout>
      )}
      {o.notes.length > 0 && <Callout tone="info" role="status"><ul className="eval-weak">{o.notes.map((t) => <li key={t}>{t}</li>)}</ul></Callout>}
      <Tile title={n === 0 ? "Each run's own metrics" : n === 1 ? 'Metric by run' : 'Overall and metrics by run'} titleId="eval-lines-title">
        {n >= 2
          ? <RunLines res={r} runs={sorted} mode={mode} onMode={setMode} hoverCard={false} title={`Lines of overall and shared metrics for each run (${n} metrics)`} />
          : <ValuesTable runs={sorted} metrics={n ? o.axes : [...new Set(Object.values(o.own).flat())]} highlight={n > 0} />}
        {hasSeparate && (
          <p className="eval-key">Not part of overall (lower is better): {sorted.map((x) => `${runName(x)}: ${separate[x.run_id].map((s) => `${metricLabel(s.metric)} ${Math.round(s.value * 10) / 10}`).join(', ') || '–'}`).join(' · ')}</p>
        )}
      </Tile>
      {n >= 3 && (
        <Tile title="Winner per phase" titleId="eval-phases-title">
          <p className="eval-key">{o.overallLabel} per run and one box per phase, each zoomed to its own data. Δ = best minus worst run, in points. Yellow dashed = minimum.</p>
          <PhaseRadars res={r} plans={boxesOf(o)} mode={mode} onMode={setMode} />
        </Tile>
      )}
      <details className="dc-card">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Details: runs by metric ({sorted.length})</summary>
        <div className="dc-table-wrap" style={{ marginTop: 10 }}>
          <table className="dc-table">
            <thead>
              <tr>
                <th scope="col">Run</th><th scope="col" className="eval-num">Overall</th>
                {r.shared_metrics.map((m) => <th key={m} scope="col" className="eval-num">{metricLabel(m)}</th>)}
                <th scope="col">Result</th><th scope="col">Bad metrics</th><th scope="col" className="eval-num">Cost / question</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((x) => (
                <tr key={x.run_id} className={x.run_id === r.winner ? 'eval-many-win' : undefined} title={runMetricsText(x, r.shared_metrics)}>
                  <th scope="row">{x.run_id === r.winner ? '🏆 ' : ''}{runName(x)}<div className="eval-pick__meta">{runModel(x)}</div></th>
                  <td className="eval-num"><b>{pct(x.overall)}</b></td>
                  {r.shared_metrics.map((m) => <td key={m} className={`eval-num${r.best_by_metric[m] === x.run_id ? ' eval-best' : ''}`} title={r.best_by_metric[m] === x.run_id ? 'best for this metric' : undefined}>{pct(x.metrics[m])}</td>)}
                  <td><span className={`dc-tag ${x.passes ? 'dc-tag--ok' : 'dc-tag--bad'}`}>{x.passes ? 'passes' : 'fails'}</span></td>
                  <td>{x.bad_metrics.length ? x.bad_metrics.map(metricLabel).join(', ') : <span className="dc-faint">none</span>}</td>
                  <td className="eval-num">{formatCost(x.cost_per_question)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="eval-note" style={{ margin: '8px 0 0' }}>Overall is the mean of the shared metrics. The best value for each metric is highlighted. Latency and cost are not part of overall.</p>
      </details>
    </>
  )
}
