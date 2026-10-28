import { Link } from 'react-router-dom'
import type { ReactNode } from 'react'
import type { Highlight } from '../../../../api/analytics-types'
import type { LogRef, ModuleId } from '../../../../api/dev-types'
import { DEV_MODULES, modulePath } from '../../registry'
import { RawLogLink } from '../../components'
import { Delta, MetricTile } from '../../../../design-system'
import type { KpiCompare } from '../../../../api/dev-types'

/** One summary number; when it comes from the real API it links to the module and raw log it was counted from. */
export function Tile({ label, value, raw, compare, mark, hint, log, module, tone }: { label: string; value: ReactNode; /** number behind `value`, for the change against the previous period */ raw?: number; compare?: KpiCompare | null; mark?: 'best' | 'worst'; hint?: ReactNode; log?: LogRef | null; module?: ModuleId; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <MetricTile label={label} value={value} tone={tone} hint={hint} footer={(module || log) && (
        <div className="reports-tile-links">
          {module && <Link to={modulePath(module)} className="dc-link">Open {DEV_MODULES.find((m) => m.id === module)?.label ?? module}</Link>}
          {log && <RawLogLink log={log} />}
        </div>
      )}>
      {raw !== undefined && compare !== undefined && (
        <div className="reports-tile-delta">
          {compare ? <Delta current={raw} compare={compare} /> : <span className="dc-faint">no previous data</span>}
          {mark && <span className={mark === 'best' ? 'dc-tag dc-tag--ok' : 'dc-tag dc-tag--bad'}>{mark === 'best' ? 'Best move' : 'Worst move'}</span>}
        </div>
      )}
    </MetricTile>
  )
}

/** Best and worst by metric, named. */
export function Highlights({ items }: { items: Highlight[] | undefined }) {
  if (!items || items.length === 0) return null
  return (
    <ul className="reports-highlights" aria-label="Best and worst">
      {items.map((h) => (
        <li key={h.metric}>
          <span className="reports-highlights__metric">{h.metric}</span>
          <span className="dc-tag dc-tag--ok">Best</span> {h.best}
          <span className="dc-tag dc-tag--bad">Worst</span> {h.worst}
        </li>
      ))}
    </ul>
  )
}
