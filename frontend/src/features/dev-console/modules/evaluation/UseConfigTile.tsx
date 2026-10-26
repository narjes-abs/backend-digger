import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Profile } from '../../../../api/dev-types'
import { realPipelineApi, realSettingLabels } from '../pipeline/profile-api'
import { profileChanges, showVal, valuesFromRunConfig, winnerProfileName } from './eval-logic'
import type { SettingChange } from './eval-logic'
import type { EvalRun } from './eval-types'

interface Plan { base: Profile; fallback: boolean; values: Record<string, number | string | boolean>; changes: SettingChange[] }

/** "Use this config": saves the winner's settings as a NEW profile (an existing one is never overwritten). */
export function UseConfigTile({ run, runName, hasWinner }: { run: EvalRun | undefined; runName: string; hasWinner: boolean }) {
  const [plan, setPlan] = useState<Plan>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<{ profile: Profile; activated: boolean }>()

  const open = async () => {
    if (!run) return
    setBusy(true); setError('')
    try {
      const [profiles, labels] = await Promise.all([realPipelineApi.list(), realSettingLabels()])
      const wanted = run.config.profile?.id
      const found = profiles.find((p) => p.id === wanted)
      const base = found ?? profiles.find((p) => p.active) ?? profiles[0]
      if (!base) throw new Error('No profile to start from')
      const values = valuesFromRunConfig(run.config, base.values)
      setPlan({ base, fallback: !found, values, changes: profileChanges(base.values, values, labels) })
      setName(winnerProfileName(runName))
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const save = async (activate: boolean) => {
    if (!plan || !name.trim()) return
    setBusy(true); setError('')
    try {
      const { created } = await realPipelineApi.create(name.trim(), plan.values, plan.base.id)
      if (activate) await realPipelineApi.activate?.(created.id)
      setSaved({ profile: created, activated: activate }); setPlan(undefined)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }

  return (
    <section className="eval-tile eval-tile--config" data-assist-id="eval-use-config" aria-label="Use this config">
      <h3 className="eval-tile__title">Use this config</h3>
      {saved ? (
        <>
          <p role="status" style={{ margin: 0 }}>Saved as new profile <b>{saved.profile.name}</b>{saved.activated ? ' and made active' : ''}. <Link to={`/dev/pipeline?profile=${encodeURIComponent(saved.profile.id)}`}>Open in Pipeline</Link></p>
          {saved.profile.needs_reindex && <div className="eval-attn" role="status"><strong>Re-index needed</strong><span>This profile changes settings that need a new index before they take effect.</span></div>}
        </>
      ) : plan ? (
        <>
          <label className="dc-field">New profile name<input className="dc-input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
          <p className="dc-muted" style={{ margin: 0 }}>Starts from {plan.fallback ? 'the active profile' : 'the profile the run used'} ({plan.base.name}); every other setting is copied.</p>
          {plan.changes.length === 0 ? <p className="dc-muted" style={{ margin: 0 }}>No setting differs from {plan.base.name}.</p> : (
            <ul className="eval-flow" aria-label="Settings that change">
              {plan.changes.map((c) => <li key={c.key}><span className="eval-flow__model">{c.label}</span><span className="dc-muted">{showVal(c.from)} → {showVal(c.to)}</span></li>)}
            </ul>
          )}
          <div className="eval-attn"><strong>Answer model not copied</strong><span>The run's answer model is the evaluation model; the chat model in the profile is not changed.</span></div>
          <div className="eval-toolbar">
            <button type="button" className="dc-btn" disabled={busy || !name.trim()} onClick={() => { void save(false) }}>Save as new profile</button>
            <button type="button" className="dc-btn" disabled={busy || !name.trim()} onClick={() => { void save(true) }}>Save and activate</button>
            <button type="button" className="dc-btn" disabled={busy} onClick={() => { setPlan(undefined); setError('') }}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="dc-muted" style={{ margin: 0 }}>Save the winner's retrieval and answer settings as a new profile. Existing profiles are never changed.</p>
          <div className="eval-toolbar">
            <button type="button" className="dc-btn dc-btn--primary" disabled={!hasWinner || !run || busy} title={hasWinner ? undefined : 'No run passes all metrics, so there is no winner to use.'} onClick={() => { void open() }}>{busy ? 'Loading...' : 'Use this config'}</button>
          </div>
        </>
      )}
      {error && <p className="dc-error" role="alert" style={{ margin: 0 }}>{error}</p>}
    </section>
  )
}
