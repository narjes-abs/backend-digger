import { ingestPageSource } from '../../../../api/backend-status'
import { useBackendStatus } from '../../useBackendStatus'
import { BackendOffline } from '../../components'
import { LiveIngest } from './LiveIngest'

/** Data sources: real (upload, live progress, records) when the developer API is on; offline shows only the offline screen, with no fake data. */
export default function Module() {
  return ingestPageSource() === 'real' ? <RealOrOffline /> : <Offline />
}

function Offline() {
  const { recheck } = useBackendStatus()
  return <BackendOffline onRetry={recheck} />
}

function RealOrOffline() {
  const { status, recheck } = useBackendStatus()
  if (status === 'checking') return <p className="dc-empty" role="status">Loading...</p>
  if (status === 'offline') return <BackendOffline onRetry={recheck} />
  return <LiveIngest />
}
