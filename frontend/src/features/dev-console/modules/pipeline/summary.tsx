import { Link } from 'react-router-dom'
import type { SettingSchema, SettingValue } from '../../../../api/dev-types'
import { flowSteps, MODE_FLAGS, MODES, pickMode } from './profile-logic'
import type { SearchMode } from './profile-logic'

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

const MODE_TEXT: Record<SearchMode, string> = {
  semantic: 'Finds passages by meaning, using embeddings only.',
  keyword: 'Finds passages by matching words (BM25), no embeddings.',
  hybrid: 'Runs both and merges the results; needs semantic and keyword on.',
}

/** Retrieval mode: one choice out of three (it sets the default mode and the modes switched on). */
export function ModePicker({ values, errors, disabled, defaultSetting, onChange }: {
  values: Values
  errors: Record<string, string>
  disabled: boolean
  defaultSetting?: SettingSchema
  onChange: (next: Values) => void
}) {
  const error = errors.retrieval_default_mode ?? errors[MODE_FLAGS.semantic] ?? errors[MODE_FLAGS.hybrid]
  const def = String(values.retrieval_default_mode ?? defaultSetting?.default ?? 'hybrid') as SearchMode
  return (
    <div className="mp" data-assist-id="pipeline-modes">
      <div className="mp__block">
        <span className="mp__label" id="mp-modes-label">Retrieval mode</span>
        <div className="dc-seg mp__seg" role="radiogroup" aria-labelledby="mp-modes-label" aria-describedby="mp-hint">
          {MODES.map((m: SearchMode) => (
            <button key={m} type="button" role="radio" className="dc-seg__btn" aria-checked={def === m} aria-pressed={def === m} disabled={disabled} onClick={() => onChange(pickMode(values, m))}>{m[0].toUpperCase() + m.slice(1)}</button>
          ))}
        </div>
      </div>
      <p id="mp-hint" className={`sf__hint mp__hint${error ? ' is-error' : ''}`} role={error ? 'alert' : undefined}>
        {error ?? MODE_TEXT[def] ?? 'Pick how passages are found.'}
      </p>
    </div>
  )
}
