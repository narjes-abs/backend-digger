import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Profile } from '../../../../api/dev-types'
import { useAsync } from '../../hooks'
import { AsyncView, ModulePage } from '../../components'
import { Playground } from './Playground'
import { SearchCompare } from './SearchCompare'
import './testlab.css'

type Tab = 'playground' | 'search'

export default function Module() {
  const state = useAsync((c) => c.listProfiles())
  return (
    <ModulePage title="Test lab" subtitle="Try questions on a profile and compare how each search mode ranks the knowledge base. Scored runs live in Evaluation.">
      <AsyncView state={state}>{(profiles) => <Lab profiles={profiles} />}</AsyncView>
    </ModulePage>
  )
}

function Lab({ profiles }: { profiles: Profile[] }) {
  const [params, setParams] = useSearchParams()
  const rawTab = params.get('tab')
  const tab: Tab = rawTab === 'search' ? rawTab : 'playground'
  const urlProfile = params.get('profile')
  const [profileId, setProfileId] = useState(() => (profiles.some((p) => p.id === urlProfile) ? (urlProfile as string) : (profiles.find((p) => p.active) ?? profiles[0]).id))

  function update(next: Record<string, string | null>) {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(next)) { if (v === null) p.delete(k); else p.set(k, v) }
    setParams(p, { replace: true })
  }

  const tabs: Array<{ id: Tab; label: string }> = [{ id: 'playground', label: 'Playground' }, { id: 'search', label: 'Search compare' }]
  return (
    <>
      <div className="dc-tabs" role="tablist" aria-label="Test lab sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" id={`testlab-tab-${t.id}`} aria-controls={`testlab-panel-${t.id}`} aria-selected={tab === t.id} className="dc-tab" data-assist-id={`testlab-tab-${t.id}`} onClick={() => update({ tab: t.id })}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`testlab-panel-${tab}`} aria-labelledby={`testlab-tab-${tab}`}>
        {tab === 'search' ? <SearchCompare /> : <Playground profiles={profiles} profileId={profileId} onProfile={(id) => { setProfileId(id); update({ profile: id }) }} />}
      </div>
    </>
  )
}
