import type { KpiCompare } from '../../../api/dev-types'

export type DeltaTone = 'good' | 'bad' | 'tie'
export interface Delta {
  /** current minus previous, in the unit of the metric */
  amount: number
  /** "+3.2 pp", "-120 ms", "+4"; "no change" when the rounded amount is 0 */
  text: string
  arrow: '▲' | '▼' | '▬'
  /** green (good) when the metric moved the way `better` says, red (bad) when it moved the other way */
  tone: DeltaTone
}

function roundTo(n: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

/** Change of a metric against the previous period, formatted and judged by whether higher or lower is better. */
export function deltaOf(current: number, c: Pick<KpiCompare, 'prev' | 'better' | 'unit'>): Delta {
  const digits = c.unit === 'pp' ? 1 : 0
  const amount = roundTo(current - c.prev, digits)
  if (amount === 0) return { amount: 0, text: 'no change', arrow: '▬', tone: 'tie' }
  const up = amount > 0
  const good = c.better === 'higher' ? up : !up
  const sign = up ? '+' : '-'
  const abs = Math.abs(amount)
  const text = c.unit === 'pp' ? `${sign}${abs.toFixed(1)} pp` : c.unit === 'ms' ? `${sign}${abs.toLocaleString('en-US')} ms` : `${sign}${abs.toLocaleString('en-US')}`
  return { amount, text, arrow: up ? '▲' : '▼', tone: good ? 'good' : 'bad' }
}

/** Screen-reader sentence for a delta. */
export function deltaLabel(d: Delta): string {
  if (d.tone === 'tie') return 'No change against the previous period'
  return `${d.text} against the previous period, ${d.tone === 'good' ? 'better' : 'worse'}`
}
