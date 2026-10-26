import { useSearchParams } from 'react-router-dom'
import { useBackendStatus } from '../../../../api/dev-real'
import { usePageContext } from '../../assistant/page-context'
import { BackendOffline, ModulePage } from '../../components'
import { COMPARE_TAB_LABEL } from './eval-logic'
import { CompareTab } from './CompareTab'
import { RunsTab } from './RunsTab'
import { TestSetTab } from './TestSetTab'
import './evaluation.css'

const TABS = [
  { id: 'runs', label: 'Runs' },
  { id: 'testset', label: 'Test set' },
  { id: 'compare', label: COMPARE_TAB_LABEL },
] as const
type TabId = (typeof TABS)[number]['id']

/** Page context while no tab is mounted (backend offline or still being checked). */
function IdleContext({ tab, status }: { tab: TabId; status: string }) {
  usePageContext({ tab, title: TABS.find((t) => t.id === tab)?.label ?? tab, context: { backend: status } })
  return null
}

export default function Module() {
  const [params, setParams] = useSearchParams()
  const { status, recheck } = useBackendStatus()
  const raw = params.get('tab')
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : 'runs'
  const go = (id: TabId) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', id); return n }, { replace: true })

  return (
    <ModulePage title="Evaluation" subtitle="Measure it: score the test set, run it, and compare runs and find the winner.">
      <div className="dc-tabs" role="tablist" aria-label="Evaluation sections">
        {TABS.map((t, i) => (
          <button key={t.id} type="button" role="tab" id={`eval-tab-${t.id}`} aria-controls="eval-panel" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} className="dc-tab" data-assist-id={`eval-tab-${t.id}`} onClick={() => go(t.id)}
            onKeyDown={(e) => {
              const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              if (!d) return
              e.preventDefault()
              const next = TABS[(i + d + TABS.length) % TABS.length].id
              go(next)
              requestAnimationFrame(() => document.getElementById(`eval-tab-${next}`)?.focus())
            }}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id="eval-panel" aria-labelledby={`eval-tab-${tab}`}>
        {status === 'offline' ? <><IdleContext tab={tab} status={status} /><BackendOffline onRetry={recheck} /></>
          : status === 'checking' ? <><IdleContext tab={tab} status={status} /><div className="dc-card dc-empty" role="status">Checking the backend...</div></>
          : tab === 'testset' ? <TestSetTab /> : tab === 'runs' ? <RunsTab /> : <CompareTab />}
      </div>
    </ModulePage>
  )
}
