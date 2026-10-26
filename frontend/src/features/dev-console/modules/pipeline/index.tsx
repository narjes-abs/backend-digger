import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { isRealDevApi, useBackendStatus } from '../../../../api/dev-real'
import type { PipelineSchema, Profile, SettingValue } from '../../../../api/dev-types'
import { applyDefaults, diffValues, isSliceLocked, SchemaForm, validate } from '../../../../components/forms'
import { formatAgo } from '../../../../api/dev-logic'
import { usePageContext } from '../../assistant/page-context'
import { useDevClient } from '../../context'
import { useAsync } from '../../hooks'
import { AsyncView, ConfirmDialog, ModulePage } from '../../components'
import { listRuns } from '../evaluation/eval-api'
import type { EvalRun } from '../evaluation/eval-types'
import { backupErrors, changedByGroup, copyName, defaultGroup, differences, latestRunFor, modeErrors, renameError, showValue, visibleSettings } from './profile-logic'
import { FlowStrip, ModePicker, ProfileSummary } from './summary'
import { mockPipelineApi, realPipelineApi } from './profile-api'
import type { PipelineApi } from './profile-api'
import './pipeline.css'

type Values = Record<string, SettingValue>

export default function Module() {
  const client = useDevClient()
  const { status, recheck } = useBackendStatus()
  const real = isRealDevApi() && status === 'online'
  const api = useMemo(() => (real ? realPipelineApi : mockPipelineApi(client)), [real, client])
  const state = useAsync(async () => (status === 'checking' ? new Promise<never>(() => {}) : { schema: await api.getSchema(), profiles: await api.list() }), [api, status])
  return (
    <ModulePage title="Pipeline config" subtitle="One card per pipeline step. The active profile is used by search, the chat agent and evaluation runs.">
      {status === 'offline' && isRealDevApi() && (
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
  const [params, setParams] = useSearchParams()
  const allSettings = useMemo(() => schema.steps.flatMap((s) => s.settings), [schema])

  const [profiles, setProfiles] = useState(initialProfiles)
  const fromUrl = params.get('profile')
  const [selectedId, setSelectedId] = useState(() => (initialProfiles.some((p) => p.id === fromUrl) ? (fromUrl as string) : (initialProfiles.find((p) => p.active) ?? initialProfiles[0]).id))
  const selected = profiles.find((p) => p.id === selectedId) ?? profiles[0]
  const readOnly = selected.builtin === true
  const saved = useMemo(() => applyDefaults(allSettings, selected.values), [allSettings, selected])
  const [draft, setDraft] = useState<Values>(saved)
  const [compareId, setCompareId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [groups, setGroups] = useState<Record<string, string>>({})
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [failure, setFailure] = useState('')

  const changed = useMemo(() => new Set(diffValues(draft, saved).map((d) => d.key)), [draft, saved])
  const dirty = changed.size > 0
  const errors = useMemo(() => ({ ...validate(allSettings, draft), ...modeErrors(draft), ...backupErrors(allSettings, draft) }), [allSettings, draft])
  const errorKeys = Object.keys(errors)
  const compareProfile = profiles.find((p) => p.id === compareId && p.id !== selected.id)
  const labelOf = useMemo(() => new Map(allSettings.map((s) => [s.key, s.label])), [allSettings])
  const defaultProfile = profiles.find((p) => p.builtin) ?? profiles.find((p) => p.id === 'default')
  const isDefault = selected.id === defaultProfile?.id
  const vsDefault = useMemo(
    () => (defaultProfile && !isDefault ? differences(draft, applyDefaults(allSettings, defaultProfile.values), labelOf) : []),
    [defaultProfile, isDefault, draft, allSettings, labelOf],
  )
  const [runs, setRuns] = useState<EvalRun[] | null>(null)
  useEffect(() => {
    if (!api.real) return
    let live = true
    listRuns().then((r) => { if (live) setRuns(r) }).catch(() => { if (live) setRuns([]) })
    return () => { live = false }
  }, [api])
  const latestRun = runs ? latestRunFor(runs, selected.id) : undefined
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

  function select(id: string) {
    const p = profiles.find((x) => x.id === id)
    if (!p) return
    setSelectedId(id)
    setDraft(applyDefaults(allSettings, p.values))
    setCompareId('')
    setRenaming(false)
    setMessage('')
    setFailure('')
    setParams({ profile: id }, { replace: true })
  }

  function requestSwitch(id: string) {
    if (id === selected.id) return
    if (dirty) setPendingSwitch(id)
    else select(id)
  }

  /** Runs a write; shows the server's message when it fails. */
  async function run<T>(work: () => Promise<T>, failMessage = 'Could not save'): Promise<T | undefined> {
    setBusy(true)
    setFailure('')
    try {
      return await work()
    } catch (e) {
      setFailure(`${failMessage}: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  async function save(): Promise<boolean> {
    if (errorKeys.length || readOnly) return false
    const next = await run(() => api.update(selected.id, { values: draft }))
    if (!next) return false
    setProfiles(next)
    setMessage(`Saved profile "${selected.name}".`)
    return true
  }

  async function duplicate() {
    const name = copyName(selected.name, profiles.map((p) => p.name))
    const r = await run(() => api.create(name, draft, selected.id), 'Could not duplicate')
    if (r) {
      setProfiles(r.profiles)
      setSelectedId(r.created.id)
      setCompareId('')
      setMessage(`Created "${name}" from the current values.`)
      setParams({ profile: r.created.id }, { replace: true })
    }
  }

  async function rename(e: FormEvent) {
    e.preventDefault()
    if (renameError(renameValue, selected, profiles)) return
    const next = await run(() => api.update(selected.id, { name: renameValue.trim() }), 'Could not rename')
    if (next) {
      setProfiles(next)
      setRenaming(false)
      setMessage(`Renamed to "${renameValue.trim()}".`)
    }
  }

  async function remove() {
    setConfirmDelete(false)
    const next = await run(() => api.remove(selected.id), 'Could not delete')
    if (!next) return
    setProfiles(next)
    const first = next.find((p) => p.active) ?? next[0]
    setSelectedId(first.id)
    setDraft(applyDefaults(allSettings, first.values))
    setParams({ profile: first.id }, { replace: true })
    setMessage(`Deleted profile "${selected.name}".`)
  }

  async function makeActive() {
    if (!api.activate) return
    const next = await run(() => api.activate!(selected.id), 'Could not activate')
    if (next) {
      setProfiles(next)
      setMessage(`"${selected.name}" is now the active profile: search, the chat agent and new evaluation runs use it.`)
    }
  }

  async function testProfile() {
    if (dirty && !(await save())) return
    navigate(`/dev/evaluation?tab=runs&profile=${encodeURIComponent(selected.id)}`)
  }

  const renameErr = renaming ? renameError(renameValue, selected, profiles) : undefined

  return (
    <>
      <div className="pipeline-bar">
        <label className="dc-field">
          Profile
          <select className="dc-input" data-assist-id="pipeline-profile-select" value={selected.id} onChange={(e) => requestSwitch(e.target.value)} disabled={busy}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="dc-field">
          Compare with
          <select className="dc-input" data-assist-id="pipeline-compare-select" value={compareProfile?.id ?? ''} onChange={(e) => setCompareId(e.target.value)}>
            <option value="">(none)</option>
            {profiles.filter((p) => p.id !== selected.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="dc-row">
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => { setRenaming(true); setRenameValue(selected.name) }} disabled={busy || renaming || readOnly}>Rename</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={duplicate} disabled={busy}>Duplicate</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => setConfirmDelete(true)} disabled={busy || profiles.length < 2 || readOnly}>Delete</button>
          {api.activate && <button type="button" className="dc-btn dc-btn--sm" onClick={() => { void makeActive() }} disabled={busy || selected.active === true}>{selected.active ? 'Active' : 'Make active'}</button>}
        </div>
        <span className="pipeline-bar__spacer" />
        <button type="button" className="dc-btn dc-btn--primary" onClick={testProfile} disabled={busy || errorKeys.length > 0}>
          {dirty ? 'Save and test this profile' : 'Test this profile'}
        </button>
      </div>

      {readOnly ? (
        <div className="pipeline-readonly" data-assist-id="pipeline-readonly" role="status">
          <span className="pipeline-readonly__icon" aria-hidden="true">&#128274;</span>
          <p>Default follows backend/.env: it is read-only. Duplicate it to edit.</p>
          <button type="button" className="dc-btn dc-btn--primary" onClick={duplicate} disabled={busy}>Duplicate to edit</button>
        </div>
      ) : (
        <p className="dc-faint pipeline-saved">
          {selected.active && <span className="dc-tag dc-tag--ok" style={{ marginRight: 6 }}>active</span>}
          {`Profile "${selected.name}" last saved ${formatAgo(selected.updated_at)}.`}
        </p>
      )}

      {selected.needs_reindex && (
        <div className="dc-card pipeline-reindex" role="alert">
          <b>This profile needs a re-index.</b>{' '}
          It differs from the data in the index: {(selected.reindex_keys ?? []).map((k) => labelOf.get(k) ?? k).join(', ')}. Search and answers keep using the existing chunks until the data is re-indexed.{' '}
          <Link className="dc-btn dc-btn--sm" to="/dev/ingest">Re-index in Data sources</Link>
        </div>
      )}

      <ProfileSummary
        selectedName={selected.name}
        activeName={profiles.find((p) => p.active)?.name}
        isDefault={isDefault}
        diffs={vsDefault}
        needsReindex={selected.needs_reindex === true}
        reindexLabels={(selected.reindex_keys ?? []).map((k) => labelOf.get(k) ?? k)}
        runsKnown={runs !== null}
        latestRun={latestRun}
        onTest={() => { void testProfile() }}
        testDisabled={busy || errorKeys.length > 0}
        testLabel="Test this profile"
      />
      <FlowStrip values={draft} changedSteps={changedSteps} reindexSteps={reindexSteps} />

      {renaming && (
        <form className="pipeline-rename" onSubmit={rename} aria-label="Rename profile">
          <label className="dc-field">
            New name
            <input className="dc-input" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus aria-invalid={renameErr ? true : undefined} />
          </label>
          <button type="submit" className="dc-btn dc-btn--sm dc-btn--primary" disabled={busy || renameErr !== undefined} style={{ alignSelf: 'flex-end' }}>Rename</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => setRenaming(false)} style={{ alignSelf: 'flex-end' }}>Cancel</button>
          {renameErr && <p className="pipeline-rename__err" role="alert">{renameErr}</p>}
        </form>
      )}

      <div role="status" aria-live="polite">
        {message && !dirty && <p className="dc-muted" style={{ margin: '0 0 12px' }}>{message}</p>}
        {failure && <p className="dc-error" role="alert">{failure}</p>}
      </div>

      {compareProfile && (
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
                      <td className="pipeline-diff__val">{showValue(d.left)}</td>
                      <td className="pipeline-diff__val">{showValue(d.right)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <div className="pipeline-cards">
        {schema.steps.map((step) => {
          const stepChanged = step.settings.filter((s) => changed.has(s.key)).length
          const locked = isSliceLocked(step.slice, schema.current_slice)
          const sel = step.group_selector
          const group = groups[step.id] ?? defaultGroup(step)
          const perGroup = changedByGroup(step, changed)
          const badPerGroup = new Set(step.settings.filter((x) => x.group && errors[x.key]).map((x) => x.group))
          return (
            <section key={step.id} className="dc-card" data-assist-id={`pipeline-step-${step.id}`} aria-labelledby={`pipeline-step-${step.id}`}>
              <div className="dc-card__head">
                <h2 className="dc-card__title" id={`pipeline-step-${step.id}`}>{step.label}</h2>
                <span className="pipeline-step__tags">
                  {readOnly && <span className="dc-tag" title="Read-only profile">read-only</span>}
                  {stepChanged > 0 && <span className="dc-tag dc-tag--warn">{stepChanged} changed</span>}
                  <span className={`dc-tag${locked ? ' dc-tag--slice' : ''}`} title={locked ? `Available from slice ${step.slice}` : `Slice ${step.slice}`}>{step.slice}</span>
                </span>
              </div>
              <p className="pipeline-step__desc">{step.description}</p>
              {step.id === 'retrieval' && (
                <ModePicker values={draft} errors={errors} disabled={busy || readOnly || locked} defaultSetting={step.settings.find((x) => x.key === 'retrieval_default_mode')}
                  onChange={(next) => { setMessage(''); setDraft(next) }} />
              )}
              {sel && (
                <div className="pipeline-group sf__row">
                  <div className="sf__head"><label className="sf__label" htmlFor={`pipeline-group-${step.id}`}>{sel.label}</label></div>
                  <div className="sf__control">
                    <select id={`pipeline-group-${step.id}`} className="sf__input" value={group} onChange={(e) => setGroups((g) => ({ ...g, [step.id]: e.target.value }))}>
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
                onChange={(key, value) => { setMessage(''); setDraft((d) => ({ ...d, [key]: value })) }}
              />
            </section>
          )
        })}
      </div>

      {dirty && (
        <div className="pipeline-unsaved" data-assist-id="pipeline-unsaved-bar" data-assistant-lift role="region" aria-label="Unsaved changes">
          <div>
            <p className="pipeline-unsaved__text">Unsaved changes: {changed.size} setting{changed.size === 1 ? '' : 's'} in "{selected.name}"</p>
            {errorKeys.length > 0 && <p className="pipeline-unsaved__errs">Fix {errorKeys.length} invalid value{errorKeys.length === 1 ? '' : 's'} before saving.</p>}
          </div>
          <div className="dc-row">
            <button type="button" className="dc-btn" onClick={() => { setDraft(saved); setMessage('Changes discarded.') }} disabled={busy}>Discard</button>
            <button type="button" className="dc-btn dc-btn--primary" onClick={() => { void save() }} disabled={busy || errorKeys.length > 0}>{busy ? 'Saving...' : 'Save'}</button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingSwitch !== null}
        title="Discard unsaved changes?"
        confirmLabel="Discard and switch"
        danger
        onConfirm={() => { const id = pendingSwitch; setPendingSwitch(null); if (id) select(id) }}
        onCancel={() => setPendingSwitch(null)}
      >
        <p>"{selected.name}" has {changed.size} unsaved change{changed.size === 1 ? '' : 's'}. Switching profile drops them.</p>
      </ConfirmDialog>
      <ConfirmDialog open={confirmDelete} title="Delete this profile?" confirmLabel="Delete" danger onConfirm={() => { void remove() }} onCancel={() => setConfirmDelete(false)}>
        <p>Profile "{selected.name}" will be removed{api.real ? '. Evaluation runs keep a copy of the values they used' : ' from this demo'}.</p>
      </ConfirmDialog>
    </>
  )
}
