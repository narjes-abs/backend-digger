import { Link } from 'react-router-dom'
import type { SettingSchema, SettingValue } from '../../../../api/dev-types'
import type { EvalRun } from '../evaluation/eval-types'
import { formatCost, formatMetric, keyMetrics, metricLabel } from '../evaluation/eval-logic'
import { activeModes, flowSteps, MODE_FLAGS, MODES, toggleMode } from './profile-logic'
import type { Difference, SearchMode } from './profile-logic'

type Values = Record<string, SettingValue>

/** Summary first: the whole pipeline in one row, each step with its key value; click to jump to its card. */
export function FlowStrip({ values, changedSteps, reindexSteps }: { values: Values; changedSteps: Set<string>; reindexSteps: Set<string> }) {
  function jump(card: string) {
    const el = document.getElementById(`pipeline-step-${card}`)
    if (!el) return
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' })
    el.closest('section')?.classList.add('is-flash')
    window.setTimeout(() => el.closest('section')?.classList.remove('is-flash'), 1200)
  }
  return (
    <nav className="pipeline-flow" data-assist-id="pipeline-flow" aria-label="Pipeline steps">
      <ol>
        {flowSteps(values).map((s) => {
          const body = (
            <>
              <span className="pipeline-flow__label">{s.label}{changedSteps.has(s.id) && <i className="pipeline-flow__dot" title="Changed" />}{reindexSteps.has(s.id) && <i className="pipeline-flow__dot pipeline-flow__dot--warn" title="Needs re-index" />}</span>
              <span className="pipeline-flow__value" title={s.value}>{s.value}</span>
            </>
          )
          return (
            <li key={s.id}>
              {s.card ? <button type="button" className="pipeline-flow__step" onClick={() => jump(s.card as string)}>{body}</button>
                : <Link className="pipeline-flow__step pipeline-flow__step--link" to={s.href as string}>{body}</Link>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export interface SummaryProps {
  selectedName: string
  activeName?: string
  isDefault: boolean
  diffs: Difference[]
  needsReindex: boolean
  reindexLabels: string[]
  runsKnown: boolean
  latestRun?: EvalRun
  onTest: () => void
  testDisabled: boolean
  testLabel: string
}

export function ProfileSummary(p: SummaryProps) {
  const metrics = p.latestRun ? keyMetrics(p.latestRun) : []
  return (
    <section className="pipeline-summary" data-assist-id="pipeline-summary" aria-label="Profile summary">
      <div className="pipeline-tile">
        <span className="pipeline-tile__label">Active profile</span>
        <b className="pipeline-tile__value">{p.activeName ?? p.selectedName}</b>
        <span className="dc-faint">{p.activeName && p.activeName !== p.selectedName ? `Viewing "${p.selectedName}"` : 'Used by search, chat and evaluation'}</span>
      </div>
      <div className="pipeline-tile">
        <span className="pipeline-tile__label">Differences vs default</span>
        <b className="pipeline-tile__value">{p.isDefault ? 'This is the default' : p.diffs.length === 0 ? 'None' : `${p.diffs.length} setting${p.diffs.length === 1 ? '' : 's'}`}</b>
        {!p.isDefault && p.diffs.length > 0 && (
          <details className="pipeline-tile__more">
            <summary>Show list</summary>
            <ul>{p.diffs.map((d) => <li key={d.key}><span>{d.label}</span> <span className="pipeline-tile__arrow" title={`${d.from} to ${d.to}`}>{d.from} → {d.to}</span></li>)}</ul>
          </details>
        )}
      </div>
      <div className="pipeline-tile">
        <span className="pipeline-tile__label">Index</span>
        <b className="pipeline-tile__value">{p.needsReindex ? <span className="dc-tag dc-tag--warn">needs re-index</span> : <span className="dc-tag dc-tag--ok">up to date</span>}</b>
        {p.needsReindex
          ? <span className="dc-faint" title={p.reindexLabels.join(', ')}>{p.reindexLabels.join(', ')} · <Link to="/dev/ingest">Re-index in Data sources</Link></span>
          : <span className="dc-faint">Chunks match this profile</span>}
      </div>
      <div className="pipeline-tile">
        <span className="pipeline-tile__label">Latest evaluation</span>
        {p.latestRun ? (
          <>
            <b className="pipeline-tile__value pipeline-tile__metrics">
              {metrics.map((m) => <span key={m.name}>{metricLabel(m.name)} {formatMetric(m.value)}</span>)}
              <span>cost {formatCost(p.latestRun.summary?.cost_usd)}</span>
            </b>
            <Link to={`/dev/evaluation?tab=runs&profile=${encodeURIComponent(p.latestRun.config.profile?.id ?? '')}`} className="dc-faint">{p.latestRun.label}</Link>
          </>
        ) : (
          <>
            <b className="pipeline-tile__value pipeline-tile__none">{p.runsKnown ? 'No runs yet' : 'Not available offline'}</b>
            <button type="button" className="pipeline-tile__link" onClick={p.onTest} disabled={p.testDisabled}>{p.testLabel}</button>
          </>
        )}
      </div>
    </section>
  )
}

/** Search modes as a segmented multi-select with the default mode beside it. */
export function ModePicker({ values, errors, disabled, defaultSetting, onChange }: {
  values: Values
  errors: Record<string, string>
  disabled: boolean
  defaultSetting?: SettingSchema
  onChange: (next: Values) => void
}) {
  const on = new Set(activeModes(values))
  const modeError = errors[MODE_FLAGS.semantic] ?? errors[MODE_FLAGS.hybrid]
  const defError = errors.retrieval_default_mode
  const def = String(values.retrieval_default_mode ?? defaultSetting?.default ?? '')
  return (
    <div className="mp" data-assist-id="pipeline-modes">
      <div className="mp__block">
        <span className="mp__label" id="mp-modes-label">Search modes on</span>
        <div className="dc-seg mp__seg" role="group" aria-labelledby="mp-modes-label">
          {MODES.map((m: SearchMode) => (
            <button key={m} type="button" className="dc-seg__btn" aria-pressed={on.has(m)} disabled={disabled} onClick={() => onChange(toggleMode(values, m))}>{m[0].toUpperCase() + m.slice(1)}</button>
          ))}
        </div>
      </div>
      <div className="mp__block">
        <label className="mp__label" htmlFor="mp-default">Default mode</label>
        <select id="mp-default" className="sf__input" disabled={disabled} value={def} aria-invalid={defError ? true : undefined} aria-describedby="mp-hint"
          onChange={(e) => onChange({ ...values, retrieval_default_mode: e.target.value })}>
          {(defaultSetting?.options ?? MODES.map((m) => ({ value: m, label: m }))).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <p id="mp-hint" className={`sf__hint mp__hint${defError || modeError ? ' is-error' : ''}`} role={defError || modeError ? 'alert' : undefined}>
        {defError ?? modeError ?? 'Hybrid needs semantic and keyword on. The default mode is used when a request names none, and must be on.'}
      </p>
    </div>
  )
}
