import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDateTime } from '../../../../api/dev-logic'
import { usePageContext } from '../../assistant/page-context'
import { compareMany } from './eval-api'
import { formatCost, metricLabel, MANY_TITLE, savedRunsLabel } from './eval-logic'
import { UseConfigTile } from './UseConfigTile'
import { GroupedBars } from './EvalCharts'
import {
  MAX_RUNS, MIN_RUNS, bestLine, canCompare, runMetricsText, chartGroups, finishedRuns, lastN, pairParams, pct, runModel, runName, runsForTestset, sortRuns, testsetOf, testsetOptions, toggleId, winnerSummary,
} from './multi-compare'
import type { CompareManyResult, EvalRun } from './eval-types'

const WARN_KINDS: Record<string, string> = { judge_differs: 'Different judge', testset_differs: 'Different test set', format_differs: 'Different answer format', too_few_questions: 'Few questions' }

export function ManyCompare({ runs, onPair }: { runs: EvalRun[]; onPair: (a: string, b: string) => void }) {
  const done = useMemo(() => finishedRuns(runs), [runs])
  const sets = useMemo(() => testsetOptions(done), [done])
  const [testset, setTestset] = useState(sets[0] ?? '')
  const visible = useMemo(() => runsForTestset(done, testset), [done, testset])
  const [selected, setSelected] = useState<string[]>(() => lastN(runsForTestset(done, sets[0] ?? ''), 3))
  const [n, setN] = useState(3)
  const [result, setResult] = useState<CompareManyResult>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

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
  const pickLast = (k: number) => { setN(k); changeSelection(lastN(visible, k)) }
  const run = () => {
    const id = ++req.current
    setLoading(true); setError(''); setResult(undefined)
    compareMany(selected).then((r) => { if (id === req.current) setResult(r) }, (e: unknown) => { if (id === req.current) setError(e instanceof Error ? e.message : String(e)) }).finally(() => { if (id === req.current) setLoading(false) })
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
      <div className="eval-bento">
        <section className={`eval-tile eval-tile--pick${result ? '' : ' eval-tile--pickwide'}`} aria-label="Pick runs">
          <div className="dc-card__head"><h3 className="eval-tile__title">{savedRunsLabel(visible.length)}</h3><span className="dc-tag">{selected.length} selected (2 to {MAX_RUNS})</span></div>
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
                    <span className="eval-pick__meta">answer: {r.config.chat_model || 'default'} · judge: {r.config.judge_model || 'none'} · {formatDateTime(r.started_at)} · {r.rows?.length ?? r.total ?? '?'} questions · {testsetOf(r)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="eval-toolbar">
            <button type="button" className="dc-btn" disabled={!canCompare(selected) || loading} onClick={run}>{loading ? 'Comparing...' : `Compare ${selected.length} runs`}</button>
            {pair && <button type="button" className="dc-btn" onClick={() => onPair(pair.a, pair.b)}>Compare these two in detail</button>}
          </div>
          <div role="status" aria-live="polite">{loading && <p className="dc-muted" style={{ margin: 0 }}>Comparing...</p>}</div>
          {error && <p className="dc-error" role="alert" style={{ margin: 0 }}>Could not compare: {error}</p>}
        </section>
        {result && <ManyResult r={result} runs={done} />}
      </div>
    </div>
  )
}

/** Winner tile, "Use this config" tile (grid children of the compare puzzle) and the full-width chart and table. */
export function ManyResult({ r, runs = [] }: { r: CompareManyResult; runs?: EvalRun[] }) {
  const sorted = useMemo(() => sortRuns(r), [r])
  const { winner, closest } = winnerSummary(r)
  const groups = useMemo(() => chartGroups(r, sorted), [r, sorted])
  const series = sorted.map((x) => ({ id: x.run_id, name: runName(x), model: runModel(x), winner: x.run_id === r.winner, detail: runMetricsText(x, r.shared_metrics) }))
  const hasWinner = !!r.winner
  const shown = winner ?? closest
  return (
    <>
      <section className={`eval-tile eval-tile--winner eval-winner${winner ? '' : ' eval-winner--none'}`} aria-label="Winner">
        {winner ? (
          <>
            <span className="eval-winner__title">🏆 {runName(winner)}</span>
            <span className="eval-winner__meta">{runModel(winner)} · overall {pct(winner.overall)} · {formatCost(winner.cost_per_question)} per question · passes all metrics</span>
          </>
        ) : (
          <>
            <span className="eval-winner__title">No run passes all metrics</span>
            {shown && <span className="eval-winner__meta">Closest: {runName(shown)} ({runModel(shown)}), overall {pct(shown.overall)}{shown.bad_metrics.length ? `, below target on ${shown.bad_metrics.map(metricLabel).join(', ')}` : ''}</span>}
          </>
        )}
        <p className="eval-winner__best" data-assist-id="eval-best-line" role="status">{bestLine(r)}</p>
      </section>
      <UseConfigTile run={runs.find((x) => x.run_id === shown?.run_id)} runName={shown ? runName(shown) : ''} hasWinner={!!winner} />
      {r.warnings.length > 0 && (
        <div className="eval-msg eval-msg--warn eval-tile--wide" role="alert">
          <ul className="eval-weak">{r.warnings.map((w, i) => <li key={i}><b>{WARN_KINDS[w.kind] ?? w.kind}:</b> {w.text}</li>)}</ul>
        </div>
      )}
      <section className="dc-card eval-tile--wide" aria-label="Metrics by run">
        <div className="dc-card__head"><h2 className="dc-card__title">Overall and metrics by run</h2></div>
        <GroupedBars groups={groups} series={series} hasWinner={hasWinner} title="Overall and shared metrics for each run, 0 to 100 percent" />
      </section>
      <details className="dc-card eval-tile--wide">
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
