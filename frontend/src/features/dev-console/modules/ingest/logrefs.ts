import type { LogRef } from '../../../../api/dev-types'
import { MOCK_INGEST_LOG as ingestLog } from '../../../../api/mock-logs'
import { findLogLine } from './helpers'

/** Raw-log reference for a file (its first log line), else the whole ingest log. */
export function fileLog(name: string): LogRef {
  return { area: 'ingest', line: findLogLine(ingestLog, `file=${name} `) }
}

/** Raw-log reference for a source (its latest run start), else the whole ingest log. */
export function sourceLog(name: string): LogRef {
  return { area: 'ingest', line: findLogLine(ingestLog, `name="${name}"`, true) }
}

export const INGEST_LOG: LogRef = { area: 'ingest' }

/** Raw-log reference for a whole feed (batch): the run's start time, so the viewer opens at its first line. */
export function batchLog(feed: { run_id: string; started_at: string }): LogRef {
  return { area: 'ingest', run_id: feed.run_id, from: feed.started_at }
}

/** Raw-log reference for one failed file's error line (falls back to the first line of that file's log). */
export function errorLineLog(file: { name: string; log_line: number | null }): LogRef {
  return { area: 'ingest', line: file.log_line ?? findLogLine(ingestLog, `file=${file.name} `) }
}
