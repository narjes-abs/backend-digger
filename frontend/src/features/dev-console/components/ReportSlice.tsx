import type { ReactNode } from 'react'
import type { AnalyticsReportMap } from '../../../api/analytics-types'
import type { LogRange } from '../../../api/dev-real'
import { getAnalyticsReport } from '../../../api/dev-real'
import { useLiveAnalytics } from '../analytics-source'
import { useAsync } from '../hooks'
import { AsyncView } from './AsyncView'

type SliceTab = 'usage' | 'errors' | 'gaps'
const MOCK_KEY = { usage: 'usage', errors: 'errors', gaps: 'api_gaps' } as const

/** The real analytics slice of a tab, or the mock slice (with a notice) when the backend is offline or fails. */
export function ReportSlice<T extends SliceTab>({ tab, range, quiet, children }: {
  tab: T
  range: LogRange
  /** leave out the "Showing demo data" notice (the caller shows its own) */
  quiet?: boolean
  children: (slice: AnalyticsReportMap[T], live: boolean) => ReactNode
}) {
  const live = useLiveAnalytics(() => getAnalyticsReport(tab, range), [tab, range])
  const mock = useAsync((c) => c.getReports(range), [range])
  if (!live.settled) return <div className="dc-card dc-empty" role="status">Loading...</div>
  if (live.data) return <>{children(live.data, true)}</>
  return (
    <>
      {!quiet && <p className="dc-card dc-empty overview-demo" role="status">Showing demo data. {live.reason}</p>}
      <AsyncView state={mock}>{(d) => children(d[MOCK_KEY[tab]] as unknown as AnalyticsReportMap[T], false)}</AsyncView>
    </>
  )
}
