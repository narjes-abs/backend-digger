/** Errors and warnings summed over all log areas. */
export function problemCounts(rows: Array<{ errors: number; warnings: number }>): { errors: number; warnings: number } {
  return { errors: rows.reduce((s, r) => s + r.errors, 0), warnings: rows.reduce((s, r) => s + r.warnings, 0) }
}

/** One line and a tone for the last index run; `needsLook` is true when a stage failed or is still going. */
export function lastRunVerdict(stages: Array<{ status: 'done' | 'running' | 'waiting' | 'failed' }>, files: number, failed: number): { tone: 'ok' | 'warn' | 'bad'; text: string; needsLook: boolean } {
  const done = stages.filter((s) => s.status === 'done').length
  const anyFailed = stages.some((s) => s.status === 'failed') || failed > 0
  const unfinished = stages.some((s) => s.status === 'running' || s.status === 'waiting')
  const counts = `${files - failed} of ${files} files indexed, ${failed} failed`
  if (anyFailed) return { tone: 'bad', text: `${done} of ${stages.length} stages done · ${counts}`, needsLook: true }
  if (unfinished) return { tone: 'warn', text: `Still running: ${done} of ${stages.length} stages done · ${counts}`, needsLook: true }
  return { tone: 'ok', text: `All ${stages.length} stages done · ${counts}`, needsLook: false }
}

/** The glance tiles, in order. Everything else lives in its owner tab (Sources in Data sources, usage, answer checks and API gaps in their own tabs). */
export const OVERVIEW_KPI_IDS = ['documents', 'chunks', 'answers_with_source', 'median_answer_ms', 'cost_week', 'first_try_pass'] as const

export function overviewKpis<T extends { id: string }>(kpis: T[]): T[] {
  return OVERVIEW_KPI_IDS.flatMap((id) => kpis.filter((k) => k.id === id))
}
