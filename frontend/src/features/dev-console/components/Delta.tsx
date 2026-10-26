import type { KpiCompare } from '../../../api/dev-types'
import { deltaLabel, deltaOf } from './delta-logic'

/** Arrow and amount against the previous period; green when better, red when worse. */
export function Delta({ current, compare }: { current: number; compare: Pick<KpiCompare, 'prev' | 'better' | 'unit'> }) {
  const d = deltaOf(current, compare)
  return (
    <span className={`dc-delta dc-delta--${d.tone}`} role="img" aria-label={deltaLabel(d)} title="Change against the previous period">
      <span aria-hidden="true">{d.arrow} {d.text}</span>
    </span>
  )
}
