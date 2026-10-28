import type { ChatEvent, StatusData, StatusStep } from '../../api/types'

/** What a user reads while an answer loads, one short plain line per backend step. The only place with this wording. */
export const PROGRESS_LINES: Record<StatusStep, string> = {
  understand: 'Understanding your question',
  rephrase: 'Rephrasing your question',
  search: 'Searching the docs',
  lookup: 'Looking up the endpoint',
  owner: 'Finding who owns it',
  gaps: 'Checking what is missing',
  compare: 'Comparing the results',
  check: 'Checking the answer',
  recheck: 'Taking a second look',
  write: 'Writing the answer',
}

export const FIRST_LINE = 'Sending your question'
/** Lines kept in view: the current one plus the faded ones before it. */
export const MAX_VISIBLE = 3

/** The user-facing line for a status event; an event without a known step falls back by stage (never the raw label). */
export function progressLine(status: StatusData): string {
  if (status.step && PROGRESS_LINES[status.step]) return PROGRESS_LINES[status.step]
  if (status.stage === 'writing') return PROGRESS_LINES.write
  if (status.stage === 'retrieving' || status.stage === 'calling_tool') return PROGRESS_LINES.search
  return PROGRESS_LINES.compare
}

/** Add the line of a status event to the visible list (no repeat of the line just shown; at most MAX_VISIBLE kept). */
export function pushProgress(lines: string[], event: ChatEvent): string[] {
  if (event.type !== 'status') return lines
  const next = progressLine(event.data)
  if (lines[lines.length - 1] === next) return lines
  return [...lines, next].slice(-MAX_VISIBLE)
}
