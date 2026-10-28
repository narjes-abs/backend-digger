import { ingestPageSource } from '../../../../api/backend-status'
import { useBackendStatus } from '../../useBackendStatus'
import { BackendOffline } from '../../components'
import { LiveIngest } from './LiveIngest'
import { MockIngest } from './MockIngest'

/** Data sources: real (upload, live progress, records) when the developer API is on; the mock page stays as the offline fallback. */
export default function Module() {
  return ingestPageSource() === 'real' ? <RealOrFallback /> : <MockIngest />
}

function RealOrFallback() {
  const { status, recheck } = useBackendStatus()
  if (status === 'checking') return <p className="dc-empty" role="status">Loading...</p>
  if (status === 'offline') return <><BackendOffline onRetry={recheck} /><MockIngest /></>
  return <LiveIngest />
}
