import { useState } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Profile } from '../../../../api/dev-types'
import { backendLive } from '../../../../api/backend-status'
import { useBackendStatus } from '../../useBackendStatus'
import { useAsync } from '../../hooks'
import { realPipelineApi } from '../pipeline/profile-api'
import { AsyncView, ModulePage } from '../../components'
import { Segmented } from '../../../../design-system'
import { Playground } from './Playground'
import { SearchCompare } from './SearchCompare'
import { MODE_OPTIONS, modeFromParams } from './lab-logic'
import type { LabMode } from './lab-logic'
import './testlab.css'

export default function Module() {
  const { status } = useBackendStatus()
  const real = backendLive(status)
  // the same real /profiles list as Pipeline; the demo list only while the backend is not live
  const state = useAsync((c) => (status === 'checking' ? new Promise<never>(() => {}) : real ? realPipelineApi.list() : c.listProfiles()), [status, real])
  return (
    <ModulePage title="Playground" subtitle="Ask a question on a saved profile, or try a custom search of the knowledge base, one mode at a time. Scored runs live in Evaluation.">
      <AsyncView state={state}>{(profiles) => <Lab key={real ? 'real' : 'mock'} profiles={profiles} />}</AsyncView>
    </ModulePage>
  )
}

/** One mode of the page. The other mode is hidden (still mounted, so its question and results stay) until it is chosen. */
function ModeSection({ id, title, hint, active, children }: { id: LabMode; title: string; hint: string; active: boolean; children: ReactNode }) {
  return (
    <section className="pg-mode" hidden={!active} data-active={active} aria-labelledby={`pg-mode-${id}`}>
      <h2 className="pg-mode__title" id={`pg-mode-${id}`}>{title} <span className="dc-faint">{hint}</span></h2>
      {children}
    </section>
  )
}

function Lab({ profiles }: { profiles: Profile[] }) {
  const [params, setParams] = useSearchParams()
  const mode = modeFromParams(params)
  const urlProfile = params.get('profile')
  const [profileId, setProfileId] = useState(() => (profiles.some((p) => p.id === urlProfile) ? (urlProfile as string) : (profiles.find((p) => p.active) ?? profiles[0]).id))

  function update(next: Record<string, string | null>) {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(next)) { if (v === null) p.delete(k); else p.set(k, v) }
    setParams(p, { replace: true })
  }

  return (
    <div className="pg">
      <Segmented<LabMode> label="Playground mode" data-assist-id="playground-mode" options={MODE_OPTIONS} value={mode} onChange={(m) => update({ mode: m, tab: null })} />
      <ModeSection id="profile" title="Profile" hint="Pick a saved profile; you get the full answer and its trace." active={mode === 'profile'}>
        <Playground profiles={profiles} profileId={profileId} onProfile={(id) => { setProfileId(id); update({ profile: id }) }} active={mode === 'profile'} />
      </ModeSection>
      <ModeSection id="custom" title="Custom" hint="Choose the search modes, hits and filters yourself." active={mode === 'custom'}>
        <SearchCompare active={mode === 'custom'} />
      </ModeSection>
    </div>
  )
}
