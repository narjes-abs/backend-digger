import type { IngestError, IngestFailed, IngestFlag } from '../../../../api/dev-real'

export interface FailedRow {
  key: string
  kind: 'error' | 'flag'
  file: string
  run: string
  run_name?: string
  source?: string
  phase?: string
  /** raw-log line of the error; null for a flag or when the log has no line */
  logLine: number | null
  stage: string
  code: string
  message: string
  at: string
  /** data-relative paths for the "Open" links; undefined when the file is not there */
  original?: string
  errorJson?: string
  flaggedJson?: string
  detail: IngestError | IngestFlag
}

const base = (p: string) => p.split('/').pop() ?? p

export function failedPaths(files: string[]): { original?: string; errorJson?: string; flaggedJson?: string } {
  const out: { original?: string; errorJson?: string; flaggedJson?: string } = {}
  for (const f of files) {
    const n = base(f)
    if (n === 'error.json') out.errorJson = f
    else if (n === 'flagged.json') out.flaggedJson = f
    else out.original ??= f
  }
  return out
}

/** Errors and flags as one table, newest first. Flags use their rule as the code and the excerpt as the message. */
export function failedRows(d: IngestFailed): FailedRow[] {
  const rows: FailedRow[] = [
    ...d.errors.map((e, i): FailedRow => ({
      key: `e${i}-${e.run_id}-${e.file}`, kind: 'error', file: e.file, run: e.run_id, run_name: e.run_name, source: e.source, phase: e.phase, logLine: e.log_line ?? null, stage: e.stage ?? '-', code: e.code,
      message: e.message, at: e.at, ...failedPaths(e.files ?? []), detail: e,
    })),
    ...d.flags.map((f, i): FailedRow => ({
      key: `f${i}-${f.run_id}-${f.file}-${f.chunk_index}`, kind: 'flag', file: f.file, run: f.run_id, run_name: f.run_name, source: f.source, logLine: null, stage: 'guards', code: f.rule,
      message: f.excerpt, at: f.at, ...failedPaths(f.files ?? []), detail: f,
    })),
  ]
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/** Count per code, biggest first (ties alphabetical). */
export function countByCode(rows: FailedRow[]): Array<{ code: string; count: number }> {
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.code, (m.get(r.code) ?? 0) + 1)
  return [...m].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
}

export interface FailedFileGroup {
  file: string
  /** the latest failure (or flag) of this file */
  latest: FailedRow
  /** older rows of the same file, newest first */
  earlier: FailedRow[]
  /** number of distinct runs this file failed or was flagged in */
  runs: number
}

/** One group per file, newest failure first. Rows must be newest first (as `failedRows` returns them). */
export function groupByFile(rows: FailedRow[]): FailedFileGroup[] {
  const m = new Map<string, FailedRow[]>()
  for (const r of rows) m.set(r.file, [...(m.get(r.file) ?? []), r])
  return [...m].map(([file, list]) => ({ file, latest: list[0], earlier: list.slice(1), runs: new Set(list.map((r) => r.run)).size }))
}

/** Summary counts: unique failing files and total failures (flags are counted separately). */
export function failureTotals(d: IngestFailed): { files: number; failures: number } {
  return { files: new Set(d.errors.map((e) => e.file)).size, failures: d.errors.length }
}
