import { useMemo, useState } from 'react'
import { metricInfo, metricLabel } from './eval-logic'
import type { CompareManyResult as Res } from './eval-types'
import { RunSide, sideOrder } from './EvalCharts'
import { MultiLineChart, Radar, seriesStyle } from '../../../../design-system'
import { winnerIn, resultFor } from './compare-rules'
import type { PhasePlan } from './compare-rules'
import { bestByGroup, minAcceptable, pct, runName, sortRuns } from './multi-compare'
import type { WinMode } from './multi-compare'

const spread = (res: Res, vals: (r: Res['runs'][number]) => number | null | undefined) => {
  const v = res.runs.map(vals).filter((x): x is number => typeof x === 'number')
  return v.length ? Math.round((Math.max(...v) - Math.min(...v)) * 100) : 0
}
const minOf = (m: string, axes: string[]) => minAcceptable(m, axes) ?? 0.6 // metrics without a target use 0.6, so every chart shows the yellow minimum

/** Compact table of each run's own values on the given metrics (a phase with too few metrics for a chart, or runs that share nothing). Best value per column highlighted. */
export function ValuesTable({ runs, metrics, caption, highlight = true }: { runs: Res['runs']; metrics: string[]; caption?: string; highlight?: boolean }) {
  const best = (m: string) => (metricInfo(m)?.lower ? Infinity : Math.max(...runs.map((r) => r.metrics[m]).filter((v): v is number => typeof v === 'number')))
  return (
    <div className="dc-table-wrap">
      <table className="dc-table eval-values">
        {caption && <caption className="eval-key">{caption}</caption>}
        <thead><tr><th scope="col">Run</th>{metrics.map((m) => <th key={m} scope="col" className="eval-num">{metricLabel(m)}</th>)}</tr></thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.run_id}>
              <th scope="row">{runName(r)}</th>
              {metrics.map((m) => { const v = r.metrics[m]; return <td key={m} className={`eval-num${typeof v === 'number' && v === best(m) && highlight && runs.length > 1 ? ' eval-best' : ''}`}>{typeof v === 'number' ? (metricInfo(m)?.lower ? v : pct(v)) : '–'}</td> })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** One box: a radar (3+ metrics), a line chart (2) or a compact table (1), all over the same runs and the same legend colours. */
function Box({ plan, res, mode, hidden, hot }: { plan: PhasePlan; res: Res; mode: WinMode; hidden: Set<string>; hot: string | null }) {
  const sub = useMemo(() => resultFor(res, plan.axes, mode), [res, plan.axes, mode])
  const best = bestByGroup(sub, sub.runs)
  const title = `${plan.label}: ${plan.axes.length} metric${plan.axes.length === 1 ? '' : 's'} compared across ${sub.runs.length} runs`
  const index = (id: string) => res.runs.findIndex((r) => r.run_id === id)
  const style = (id: string) => seriesStyle(index(id))
  return (
    <div className={`eval-phase${plan.chart === 'table' ? ' eval-phase--table' : ''}`}>
      <h3 className="eval-phase__title">{plan.label} <span className="dc-faint">· {plan.axes.length} metric{plan.axes.length === 1 ? '' : 's'}</span></h3>
      {plan.chart === 'radar' && (
        <Radar title={title} winner={sub.winner} hidden={hidden} hot={hot}
          axes={plan.axes.map((m) => ({ key: m, label: metricLabel(m), note: `Δ${spread(sub, (r) => r.metrics[m])}`, min: minOf(m, plan.axes), best: best[m] }))}
          series={sub.runs.map((r) => ({ id: r.run_id, label: runName(r), style: style(r.run_id), values: plan.axes.map((m) => r.metrics[m] ?? null) }))} />
      )}
      {plan.chart === 'line' && (
        <MultiLineChart title={title} height={200} winner={sub.winner} hidden={hidden} hot={hot} best={best}
          groups={plan.axes.map((m) => ({ key: m, label: metricLabel(m), min: minOf(m, plan.axes) }))}
          series={sub.runs.map((r) => ({ id: r.run_id, style: style(r.run_id), values: plan.axes.map((m) => r.metrics[m] ?? null) }))}
          summary={sub.runs.map((r) => `${runName(r)}: ${plan.axes.map((m) => `${metricLabel(m)} ${pct(r.metrics[m])}`).join(', ')}`)}
          card={(gi) => {
            const m = plan.axes[gi]
            const rows = sortRuns(sub).filter((r) => !hidden.has(r.run_id)).sort((a, b) => (b.metrics[m] ?? -1) - (a.metrics[m] ?? -1))
            return { title: metricLabel(m), footer: `minimum ${pct(minOf(m, plan.axes))}`, rows: rows.map((r) => ({ id: r.run_id, style: style(r.run_id), label: r.run_id === sub.winner ? '🏆' : '', value: pct(r.metrics[m]), note: '' })) }
          }} />
      )}
      {plan.chart === 'table' && <ValuesTable runs={sub.runs} metrics={plan.axes} />}
      {plan.chart !== 'table' && (
        <ul className="eval-chips" aria-label={`${plan.label} score per run`}>
          {sub.runs.map((r) => ({ r, i: index(r.run_id) })).sort((a, b) => (b.r.overall ?? 0) - (a.r.overall ?? 0)).map(({ r, i }) => (
            <li key={r.run_id} className={hidden.has(r.run_id) ? 'is-off' : undefined} title={runName(r)}>
              <span className="chart__swatch chart__swatch--series" style={seriesStyle(i)} />{r.run_id === sub.winner ? '🏆' : ''}{pct(r.overall)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Winner per box: one box per plan (radar, line chart or compact table by metric count, see `planPhases`), all sharing one right section
 * (win type, show/hide runs). `res` is the result scored over every axis (`resultFor`); each box is rescored over its own axes.
 */
export function PhaseRadars({ res, plans, mode: modeProp, onMode }: { res: Res; plans: PhasePlan[]; mode?: WinMode; onMode?: (m: WinMode) => void }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [modeState, setModeState] = useState<WinMode>('top')
  const [hot, setHot] = useState<string | null>(null)
  const mode = modeProp ?? modeState
  const setMode = (m: WinMode) => { setModeState(m); onMode?.(m) }
  const wins = plans.map((p) => winnerIn(res.runs, p.axes, mode))
  const toggle = (id: string) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const note = plans.map((p, k) => `${p.label}: ${wins[k] ? runName(res.runs.find((r) => r.run_id === wins[k])!) : 'no winner'}`).join(' · ')
  return (
    <div className="eval-lines-wrap">
      <div className="eval-phases eval-lines-chart">
        {plans.map((p) => <Box key={p.id} plan={p} res={res} mode={mode} hidden={hidden} hot={hot} />)}
      </div>
      <RunSide res={res} runs={res.runs} order={sideOrder(res.runs, null)} hidden={hidden} winner={null} mode={mode} height="auto" fill label="Runs (tick to show or hide)" note={note}
        onMode={setMode} onToggle={toggle} onAll={() => setHidden(new Set())} onNone={() => setHidden(new Set(res.runs.map((r) => r.run_id)))} onHot={setHot} />
    </div>
  )
}
