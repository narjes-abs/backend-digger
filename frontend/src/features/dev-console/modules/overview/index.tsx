import { clockFor } from '../../../../api/dev-logic'
import './overview.css'
import { usePageContext } from '../../assistant/page-context'
import { useSearchParams } from 'react-router-dom'
import { getAnalyticsOverview, getAnalyticsReport, LOG_RANGE_LABEL, type LogRange } from '../../../../api/dev-real'
import type { AnswersSlice } from '../../../../api/analytics-types'
import { withAnswerKpis, mockAnswersReport } from '../../../../api/answers-mock'
import { AsyncView, Briefing, ModulePage, ReportSlice } from '../../components'
import { useLiveAnalytics } from '../../analytics-source'
import { useAsync } from '../../hooks'
import { Answers } from './Answers'
import { Gaps } from './Gaps'
import { Now } from './Now'
import { Usage } from './Usage'

const TABS = [
  { id: 'now', label: 'Now' },
  { id: 'usage', label: 'Usage' },
  { id: 'answers', label: 'Answers' },
  { id: 'gaps', label: 'API gaps' },
] as const
type TabId = (typeof TABS)[number]['id']
const RANGES: LogRange[] = ['24h', '7d', '30d']
const RANGE_BUTTON: Record<LogRange, string> = { '24h': '24 h', '7d': '7 d', '30d': '30 d' }

function NowTab() {
  const live = useLiveAnalytics(getAnalyticsOverview, [])
  const mock = useAsync((c) => c.getOverview())
  if (!live.settled) return <div className="dc-card dc-empty" role="status">Loading...</div>
  if (live.data) return <Now o={live.data} live />
  return (
    <>
      <p className="dc-card dc-empty" role="status">Showing demo data. {live.reason}</p>
      <AsyncView state={mock}>{(o) => <Now o={{ ...o, kpis: withAnswerKpis(o.kpis) }} />}</AsyncView>
    </>
  )
}

function AnswersTab({ range }: { range: LogRange }) {
  const live = useLiveAnalytics<AnswersSlice>(() => getAnalyticsReport('answers', range), [range])
  if (!live.settled) return <div className="dc-card dc-empty" role="status">Loading...</div>
  const label = LOG_RANGE_LABEL[range].toLowerCase()
  return (
    <>
      {!live.data && <p className="dc-card dc-empty overview-demo" role="status">Showing demo data. {live.reason}</p>}
      <Answers a={live.data ?? mockAnswersReport(range)} range={label} now={clockFor(!!live.data)} />
    </>
  )
}

function TabBriefing({ line }: { line: Parameters<typeof Briefing>[0]['lines'][number] }) {
  return <div className="overview-brief dc-card" data-assist-id="overview-tab-briefing"><Briefing lines={[line]} /></div>
}

export default function Module() {
  const [params, setParams] = useSearchParams()
  const rawTab = params.get('tab')
  const rawRange = params.get('range')
  const tab: TabId = TABS.some((t) => t.id === rawTab) ? (rawTab as TabId) : 'now'
  const range: LogRange = RANGES.find((r) => r === rawRange) ?? '7d'
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    setParams(next, { replace: true })
  }
  const go = (id: TabId) => { set('tab', id) }
  const label = LOG_RANGE_LABEL[range].toLowerCase()
  usePageContext({ tab, title: `Overview: ${TABS.find((t) => t.id === tab)?.label ?? tab}`, context: tab === 'now' ? {} : { range: label } })
  return (
    <ModulePage
      title="Overview"
      subtitle="How the knowledge base is doing now, and how it changed over time."
      actions={tab === 'now' ? undefined : (
        <div className="dc-seg" data-assist-id="overview-range" role="group" aria-label="Time range">
          {RANGES.map((r) => <button key={r} type="button" className="dc-seg__btn" aria-pressed={r === range} onClick={() => set('range', r)}>{RANGE_BUTTON[r]}</button>)}
        </div>
      )}
    >
      <div className="dc-tabs" role="tablist" aria-label="Overview sections">
        {TABS.map((t, i) => (
          <button key={t.id} type="button" role="tab" id={`overview-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="overview-panel" tabIndex={tab === t.id ? 0 : -1} className="dc-tab" data-assist-id={`overview-tab-${t.id}`} onClick={() => go(t.id)}
            onKeyDown={(e) => {
              const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              if (!d) return
              e.preventDefault()
              const next = TABS[(i + d + TABS.length) % TABS.length].id
              go(next)
              requestAnimationFrame(() => document.getElementById(`overview-tab-${next}`)?.focus())
            }}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" data-assist-id="overview-panel" id="overview-panel" aria-labelledby={`overview-tab-${tab}`}>
        {tab === 'now' && <NowTab />}
        {tab === 'answers' && <AnswersTab range={range} />}
        {tab === 'usage' && (
          <ReportSlice tab="usage" range={range}>
            {(u) => <><TabBriefing line={u.briefing} /><Usage u={u} range={label} /></>}
          </ReportSlice>
        )}
        {tab === 'gaps' && (
          <ReportSlice tab="gaps" range={range}>
            {(g, live) => <><TabBriefing line={g.briefing} /><Gaps g={g} now={clockFor(live)} /></>}
          </ReportSlice>
        )}
      </div>
    </ModulePage>
  )
}
