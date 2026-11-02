export type JobState = 'queued' | 'running' | 'done' | 'done_with_failures'

export interface JobCounts { state: JobState; total: number; done: number; failed: number; left: number; noun?: string }

/** Still waiting for its first finished action: "Queued"; a job that has started (or ended) is not. */
const waiting = ({ state, done, failed }: Pick<JobCounts, 'state' | 'done' | 'failed'>) => state === 'queued' && done === 0 && failed === 0
const finished = (state: JobState) => state === 'done' || state === 'done_with_failures'

/** The plain sentence of a background job: "Queued 1149 - 320 done, 829 left", "Running ...", "Done - 1146 done, 3 failed". */
export function jobSentence(c: JobCounts): string {
  const failedText = c.failed > 0 ? `, ${c.failed} failed` : ''
  if (finished(c.state)) return `Done - ${c.done} done${failedText}`
  return `${waiting(c) ? 'Queued' : 'Running'} ${c.noun ? `${c.total} ${c.noun}` : c.total} - ${c.done} done, ${c.left} left${failedText}`
}

/** The status tag: queued, running, done, or "done, 3 failed". */
export function jobTagText(c: Pick<JobCounts, 'state' | 'done' | 'failed'>): string {
  if (finished(c.state)) return c.failed > 0 ? `done, ${c.failed} failed` : 'done'
  return waiting(c) ? 'queued' : 'running'
}

/** `n` of `total` in whole percent, 0 to 100 (0 when there is no work). */
export function jobPercent(n: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, Math.round((n / total) * 100))) : 0
}
