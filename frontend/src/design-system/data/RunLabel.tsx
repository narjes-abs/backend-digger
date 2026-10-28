import './run-label.css'
import { hasRun, runTitle, type RunFields } from './run-label-logic'

export interface RunLabelProps extends RunFields {
  /** areas the row came from; an old row without a run name is named after them */
  areas?: string[]
  /** makes the label a button (e.g. "show only this run") */
  onClick?: () => void
}

/** Which run a log line or log-derived row belongs to, as `dev | Ingest`. A dash when the row has no run. */
export function RunLabel({ areas, onClick, ...run }: RunLabelProps) {
  if (!hasRun(run, areas)) return <span className="dc-faint">-</span>
  const title = `${runTitle(run, areas)}${run.run_id ? `. Run ${run.run_id}` : ''}` // full text: the pill is cut when narrow
  return onClick
    ? <button type="button" className="ds-run-label" title={`${title}. Click: show only this run.`} onClick={onClick}>{runTitle(run, areas)}</button>
    : <span className="ds-run-label" title={title}>{runTitle(run, areas)}</span>
}
