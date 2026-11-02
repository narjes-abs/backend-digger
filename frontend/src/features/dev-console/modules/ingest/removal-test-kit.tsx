import { act } from '@testing-library/react'
import { vi } from 'vitest'
import type { FolderRemovalPreview, Job } from '../../../../api/ingest-api'
import { RemovalStatus } from './RemovalStatus'
import { RemoveSourceDialog } from './RemoveSourceDialog'
import { useFolderRemoval } from './use-folder-removal'

export const preview = (over: Partial<FolderRemovalPreview> = {}): FolderRemovalPreview => ({ name: 'paypal', documents: 5, chunks: 120, keyword_rows: 118, flags: 2, errors: 1, raw_files: 5, failed_folders: 1, runs: 2, testset_questions: 0, indexing: [], blocked: false, ...over })
export const job = (over: Partial<Job> = {}): Job => ({ id: 'j1', kind: 'remove_folder', status: 'running', done: 0, total: 5, message: 'queued', result: null, error: null, started_at: 0, updated_at: 0, ...over })
export const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** Routes the removal's three calls; `jobs` is the sequence of answers of GET /jobs/j1 (the last one repeats, `answer` replaces the sequence). */
export function backend(o: { previews?: FolderRemovalPreview[]; start?: Response | Promise<Response>; jobs?: Array<Job | 404> }) {
  const previews = [...(o.previews ?? [preview()])]
  let jobs = [...(o.jobs ?? [])]
  const f = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('/ingest/folders/removal-preview')) return previews.length > 1 ? reply(previews.shift()) : reply(previews[0])
    if (u.endsWith('/ingest/folders/remove') && init?.method === 'POST') return o.start ?? reply({ job_id: 'j1' }, 202)
    if (u.endsWith('/jobs/j1')) { const j = jobs.length > 1 ? jobs.shift()! : jobs[0]; return j === 404 ? reply({ detail: 'unknown job' }, 404) : reply(j) }
    return reply({ detail: `unexpected ${u}` }, 500)
  })
  vi.stubGlobal('fetch', f)
  return Object.assign(f, { answer: (...next: Array<Job | 404>) => { jobs = next } })
}

export function mockDialogElement() {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
}

export const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

/** The page's wiring of the removal, without the rest of the page: one remove button per folder, the indicator, the dialog. */
export function RemovalHarness({ reload, folders = ['paypal', 'docs'] }: { reload: () => void; folders?: string[] }) {
  const removal = useFolderRemoval(reload)
  return (
    <>
      {folders.map((f) => <button key={f} type="button" disabled={removal.busy} title={removal.busy ? 'A removal is running.' : undefined} onClick={() => removal.begin(f)}>{`Remove ${f}`}</button>)}
      {removal.folder && !removal.open && <RemovalStatus folder={removal.folder} phase={removal.phase} jobView={removal.jobView} onShow={removal.reopen} onDismiss={removal.dismiss} />}
      {removal.folder && removal.open && <RemoveSourceDialog folder={removal.folder} phase={removal.phase} jobView={removal.jobView} attempt={removal.attempt} onStart={removal.start} onAgain={removal.again} onClose={removal.close} />}
    </>
  )
}
