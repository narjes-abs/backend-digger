import { useMemo } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { backendLive, backendOfflineFallback } from '../../../../api/backend-status'
import { useBackendStatus } from '../../useBackendStatus'
import type { PipelineSchema, Profile } from '../../../../api/dev-types'
import { Callout, ConfirmDialog, DeleteLink, SchemaForm, Tile, TileGrid, applyDefaults, diffValues, isSliceLocked } from '../../../../design-system'
import { clockFor, formatAgo } from '../../../../api/dev-logic'
import { usePageContext } from '../../assistant/page-context'
import { useDevClient } from '../../context'
import { useAsync } from '../../hooks'
import { AsyncView, ModulePage } from '../../components'
import { changedByGroup, defaultGroup, renameError, showValue, visibleSettings } from './profile-logic'
import { editorErrors } from './profile-editor'
import { useProfileEditor } from './useProfileEditor'
import { FlowStrip, ModePicker } from './summary'
import { StepWinner } from './StepWinner'
import { useLatestComparison } from '../evaluation/useLatestComparison'
import { mockPipelineApi, realPipelineApi } from './profile-api'
import type { PipelineApi } from './profile-api'
import './pipeline.css'

/** Sets ?profile while keeping other params. */
function withProfile(params: URLSearchParams, id: string) {
  const next = new URLSearchParams(params)
  next.set('profile', id)
  return next
}

export default function Module() {
  const client = useDevClient()
  const { status, recheck } = useBackendStatus()
  const real = backendLive(status)
  const api = useMemo(() => (real ? realPipelineApi : mockPipelineApi(client)), [real, client])
  const state = useAsync(async () => (status === 'checking' ? new Promise<never>(() => {}) : { schema: await api.getSchema(), profiles: await api.list() }), [api, status])
  return (
    <ModulePage title="Pipeline config" subtitle="One card per pipeline step. The active profile is used by search, the chat agent and evaluation runs.">
      {backendOfflineFallback(status) && (
        <p className="dc-card dc-error" role="status">
          Backend offline: these are demo profiles that only live in this browser. <button type="button" className="dc-btn dc-btn--sm" onClick={recheck}>Check again</button>
        </p>
      )}
      <AsyncView state={state}>{(d) => <Editor key={api.real ? 'real' : 'mock'} api={api} schema={d.schema} initialProfiles={d.profiles} />}</AsyncView>
    </ModulePage>
  )
}

function Editor({ api, schema, initialProfiles }: { api: PipelineApi; schema: PipelineSchema; initialProfiles: Profile[] }) {
  const navigate = useNavigate()
  const cmp = useLatestComparison()
  const [params, setParams] = useSearchParams()
  const allSettings = useMemo(() => schema.steps.flatMap((s) => s.settings), [schema])

  const { state, dispatch, selected, requestSwitch, confirmSwitch, save, duplicate, rename, remove, makeActive } = useProfileEditor(
    api, allSettings, initialProfiles, params.get('profile'), (id) => setParams(withProfile(params, id), { replace: true }),
  )
  const { profiles, draft, compareId, busy, message, groups, renaming, renameValue, pendingSwitch, failure } = state
  const readOnly = selected.builtin === true
  const saved = useMemo(() => applyDefaults(allSettings, selected.values), [allSettings, selected])

  const changed = useMemo(() => new Set(diffValues(draft, saved).map((d) => d.key)), [draft, saved])
  const dirty = changed.size > 0
  const errors = useMemo(() => editorErrors(allSettings, draft), [allSettings, draft])
  const errorKeys = Object.keys(errors)
  const compareProfile = profiles.find((p) => p.id === compareId && p.id !== selected.id)
  const labelOf = useMemo(() => new Map(allSettings.map((s) => [s.key, s.label])), [allSettings])
  const stepOfKey = useMemo(() => new Map(schema.steps.flatMap((st) => st.settings.map((x) => [x.key, st.id] as [string, string]))), [schema])
  const changedSteps = useMemo(() => new Set([...changed].map((k) => stepOfKey.get(k) ?? '')), [changed, stepOfKey])
  const reindexSteps = useMemo(() => new Set((selected.reindex_keys ?? []).map((k) => stepOfKey.get(k) ?? '')), [selected, stepOfKey])
  const diff = useMemo(
    () => (compareProfile ? diffValues(draft, applyDefaults(allSettings, compareProfile.values)) : []),
    [compareProfile, draft, allSettings],
  )

  usePageContext({
    tab: '',
    title: 'Pipeline config',
    context: {
      profile: selected.name,
      active_profile: profiles.find((p) => p.active)?.name,
      read_only: readOnly,
      unsaved_changes: [...changed].slice(0, 10).map((k) => labelOf.get(k) ?? k),
      invalid_settings: errorKeys.length,
      compared_with: compareProfile?.name,
      differing_settings: compareProfile ? diff.length : undefined,
    },
  })

  async function testProfile() {
    if (dirty && !(await save())) return
    navigate(`/dev/evaluation?tab=runs&profile=${encodeURIComponent(selected.id)}`)
  }

  const renameErr = renaming ? renameError(renameValue, selected, profiles) : undefined

  const barEl = (
      <div className="pipeline-bar">
        <label className="dc-field">
          Profile
          <select className="dc-input" data-assist-id="pipeline-profile-select" value={selected.id} onChange={(e) => requestSwitch(e.target.value)} disabled={busy}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="dc-field">
          Compare with
          <select className="dc-input" data-assist-id="pipeline-compare-select" value={compareProfile?.id ?? ''} onChange={(e) => dispatch({ type: 'compare', id: e.target.value })}>
            <option value="">(none)</option>
            {profiles.filter((p) => p.id !== selected.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="dc-row">
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => dispatch({ type: 'startRename' })} disabled={busy || renaming || readOnly}>Rename</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => { void duplicate() }} disabled={busy}>Duplicate</button>
          <DeleteLink name={selected.name} noun="profile" disabled={busy || profiles.length < 2 || readOnly}
            message={`Profile "${selected.name}" will be removed${api.real ? '. Evaluation runs keep a copy of the values they used' : ' from this demo'}.`}
            onConfirm={() => { void remove() }} />
          {api.activate && <button type="button" className="dc-btn dc-btn--sm" onClick={() => { void makeActive() }} disabled={busy || selected.active === true}>{selected.active ? 'Active' : 'Make active'}</button>}
        </div>
        <span className="pipeline-bar__spacer" />
        <button type="button" className="dc-btn dc-btn--primary" onClick={testProfile} disabled={busy || errorKeys.length > 0}>
          {dirty ? 'Save and test this profile' : 'Test this profile'}
        </button>
      </div>
  )

  const notesEl = readOnly ? (
        <Callout icon="&#128274;" data-assist-id="pipeline-readonly" role="status" actions={<button type="button" className="dc-btn dc-btn--primary" onClick={() => { void duplicate() }} disabled={busy}>Duplicate to edit</button>}>
          Default follows backend/.env: it is read-only. Duplicate it to edit.
        </Callout>
      ) : (
        <p className="dc-faint pipeline-saved">
          {selected.active && <span className="dc-tag dc-tag--ok" style={{ marginRight: 6 }}>active</span>}
          {`Profile "${selected.name}" last saved ${formatAgo(selected.updated_at, clockFor(api.real))}.`}
        </p>
      )

  const reindexEl = selected.needs_reindex && (
        <Callout role="alert">
          <b>This profile needs a re-index.</b>{' '}
          It differs from the data in the index: {(selected.reindex_keys ?? []).map((k) => labelOf.get(k) ?? k).join(', ')}. Search and answers keep using the existing chunks until the data is re-indexed.{' '}
          <Link className="dc-btn dc-btn--sm" to="/dev/ingest">Re-index in Data sources</Link>
        </Callout>
      )

  const flowEl = (
      <FlowStrip values={draft} changedSteps={changedSteps} reindexSteps={reindexSteps} />
  )

  const renameEl = renaming && (
        <form className="pipeline-rename" onSubmit={(e: FormEvent) => { e.preventDefault(); void rename() }} aria-label="Rename profile">
          <label className="dc-field">
            New name
            <input className="dc-input" value={renameValue} onChange={(e) => dispatch({ type: 'renameInput', value: e.target.value })} autoFocus aria-invalid={renameErr ? true : undefined} />
          </label>
          <button type="submit" className="dc-btn dc-btn--sm dc-btn--primary" disabled={busy || renameErr !== undefined} style={{ alignSelf: 'flex-end' }}>Rename</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => dispatch({ type: 'cancelRename' })} style={{ alignSelf: 'flex-end' }}>Cancel</button>
          {renameErr && <p className="pipeline-rename__err" role="alert">{renameErr}</p>}
        </form>
      )

  const statusEl = (
      <div role="status" aria-live="polite">
        {message && !dirty && <p className="dc-muted" style={{ margin: '0 0 12px' }}>{message}</p>}
        {failure && <p className="dc-error" role="alert">{failure}</p>}
      </div>
  )

  const diffEl = compareProfile && (
        <section className="dc-card pipeline-diff" data-assist-id="pipeline-diff" aria-label={`Differences between ${selected.name} and ${compareProfile.name}`}>
          <div className="dc-card__head">
            <h2 className="dc-card__title">Diff: {selected.name}{dirty ? ' (with unsaved changes)' : ''} vs {compareProfile.name}</h2>
            <span className={`dc-tag${diff.length ? ' dc-tag--warn' : ' dc-tag--ok'}`}>{diff.length ? `${diff.length} different` : 'identical'}</span>
          </div>
          {diff.length === 0 ? <p className="dc-muted" style={{ margin: 0 }}>All settings have the same values.</p> : (
            <div className="dc-table-wrap">
              <table className="dc-table">
                <thead><tr><th scope="col">Setting</th><th scope="col">{selected.name}</th><th scope="col">{compareProfile.name}</th></tr></thead>
                <tbody>
                  {diff.map((d) => (
                    <tr key={d.key}>
                      <td>{labelOf.get(d.key) ?? d.key}<div className="dc-faint">{d.key}</div></td>
                      <td className="dc-mono">{showValue(d.left)}</td>
                      <td className="dc-mono">{showValue(d.right)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )

  const renderStep = (step: PipelineSchema['steps'][number]) => {
          const stepChanged = step.settings.filter((s) => changed.has(s.key)).length
          const locked = isSliceLocked(step.slice, schema.current_slice)
          const sel = step.group_selector
          const group = groups[step.id] ?? defaultGroup(step)
          const perGroup = changedByGroup(step, changed)
          const badPerGroup = new Set(step.settings.filter((x) => x.group && errors[x.key]).map((x) => x.group))
          return (
            <Tile key={step.id} data-assist-id={`pipeline-step-${step.id}`} title={step.label} titleId={`pipeline-step-${step.id}`} actions={
                <span className="pipeline-step__tags">
                  {readOnly && <span className="dc-tag" title="Read-only profile">read-only</span>}
                  {stepChanged > 0 && <span className="dc-tag dc-tag--warn">{stepChanged} changed</span>}
                  <span className={`dc-tag${locked ? ' dc-tag--slice' : ''}`} title={locked ? `Available from slice ${step.slice}` : `Slice ${step.slice}`}>{step.slice}</span>
                </span>
              }>
              <p className="pipeline-step__desc">{step.description}</p>
              {step.id === 'retrieval' && (
                <ModePicker values={draft} errors={errors} disabled={busy || readOnly || locked} defaultSetting={step.settings.find((x) => x.key === 'retrieval_default_mode')}
                  onChange={(next) => dispatch({ type: 'draft', values: next })} />
              )}
              {sel && (
                <div className="pipeline-group sf__row">
                  <div className="sf__head"><label className="sf__label" htmlFor={`pipeline-group-${step.id}`}>{sel.label}</label></div>
                  <div className="sf__control">
                    <select id={`pipeline-group-${step.id}`} className="sf__input" value={group} onChange={(e) => dispatch({ type: 'group', step: step.id, value: e.target.value })}>
                      {sel.options.map((o) => {
                        const n = perGroup[o.value] ?? 0
                        return <option key={o.value} value={o.value}>{o.label}{n > 0 ? ` (${n} changed)` : ''}{badPerGroup.has(o.value) ? ' (invalid)' : ''}</option>
                      })}
                    </select>
                  </div>
                </div>
              )}
              <SchemaForm
                skip={step.id === 'retrieval' ? ['mode_semantic', 'mode_keyword', 'mode_hybrid', 'retrieval_default_mode'] : []}
                readOnly={readOnly}
                settings={visibleSettings(step, group)}
                values={draft}
                currentSlice={schema.current_slice}
                errors={errors}
                disabled={busy}
                changedKeys={changed}
                onChange={(key, value) => dispatch({ type: 'setting', key, value })}
              />
              <StepWinner stepId={step.id} cmp={cmp} />
            </Tile>
          )
        }

  return (
    <>
      <div className="pipeline-page">
        {barEl}
        {notesEl}
        {renameEl}
        {statusEl}
        {diffEl}
        {reindexEl}
        {flowEl}
        <TileGrid balanced>{schema.steps.map(renderStep)}</TileGrid>
      </div>

      {dirty && (
        <div className="pipeline-unsaved" data-assist-id="pipeline-unsaved-bar" data-assistant-lift role="region" aria-label="Unsaved changes">
          <div>
            <p className="pipeline-unsaved__text">Unsaved changes: {changed.size} setting{changed.size === 1 ? '' : 's'} in "{selected.name}"</p>
            {errorKeys.length > 0 && <p className="pipeline-unsaved__errs">Fix {errorKeys.length} invalid value{errorKeys.length === 1 ? '' : 's'} before saving.</p>}
          </div>
          <div className="dc-row">
            <button type="button" className="dc-btn" onClick={() => dispatch({ type: 'discard' })} disabled={busy}>Discard</button>
            <button type="button" className="dc-btn dc-btn--primary" onClick={() => { void save() }} disabled={busy || errorKeys.length > 0}>{busy ? 'Saving...' : 'Save'}</button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingSwitch !== null}
        title="Discard unsaved changes?"
        confirmLabel="Discard and switch"
        danger
        onConfirm={confirmSwitch}
        onCancel={() => dispatch({ type: 'cancelSwitch' })}
      >
        <p>"{selected.name}" has {changed.size} unsaved change{changed.size === 1 ? '' : 's'}. Switching profile drops them.</p>
      </ConfirmDialog>
    </>
  )
}
