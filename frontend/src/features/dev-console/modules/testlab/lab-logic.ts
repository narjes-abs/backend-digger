import type { TestRow, TestSummary } from '../../../../api/dev-types'
import { formatMs, formatRatio } from '../../../../api/format'

export { formatMs }

export interface SummaryDelta {
  hit_rate: number
  avg_score: number
  avg_ms: number
}

/** b minus a for each summary figure (positive hit_rate / avg_score = b is better, positive avg_ms = b is slower). */
export function summaryDelta(a: TestSummary, b: TestSummary): SummaryDelta {
  return { hit_rate: b.hit_rate - a.hit_rate, avg_score: b.avg_score - a.avg_score, avg_ms: b.avg_ms - a.avg_ms }
}

export function formatPct(rate: number): string {
  return formatRatio(rate)
}

/** Signed difference for display: "+20 pts", "-0.04", "+312 ms". Zero shows without sign. */
export function formatDelta(value: number, unit: 'pts' | 'score' | 'ms'): string {
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (unit === 'pts') return `${sign}${Math.round(abs * 100)} pts`
  if (unit === 'score') return `${sign}${abs.toFixed(2)}`
  return `${sign}${Math.round(abs)} ms`
}

/** Row of a run by question id. */
export function rowFor(rows: TestRow[], questionId: string): TestRow | undefined {
  return rows.find((r) => r.question_id === questionId)
}

/** Question ids where the two runs disagree on hit/miss. */
export function disagreements(a: TestRow[], b: TestRow[]): string[] {
  return a.filter((r) => { const o = rowFor(b, r.question_id); return o !== undefined && o.hit !== r.hit }).map((r) => r.question_id)
}

/** The two ways to use the page: a saved profile (full agent answer and trace) or a custom search (modes, hits, filters). */
export type LabMode = 'profile' | 'custom'
export const MODE_OPTIONS: Array<{ value: LabMode; label: string }> = [{ value: 'profile', label: 'Profile' }, { value: 'custom', label: 'Custom' }]

/** The mode in the address: `?mode=custom`; the old `?tab=search` link means custom, anything else is profile. */
export function modeFromParams(params: URLSearchParams): LabMode {
  const mode = params.get('mode')
  if (mode === 'custom' || mode === 'profile') return mode
  return params.get('tab') === 'search' ? 'custom' : 'profile'
}
