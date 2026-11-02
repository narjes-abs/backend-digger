/** Real calls of the Data sources page (backend api/routers/ingest_live.py). */
import { DEV_API_URL, devApiEnabled, request } from './dev-real'
import { authFetch } from './auth'
import type { Feed, IngestEvent } from './dev-types'
import type { LiveDocument, LiveSource, MockResult, ReindexResult } from './ingest-types'

/**
 * Server-Sent Events: pass the text received so far, get the complete `data:` events and the unfinished rest back.
 * Comment lines (": keep-alive") and broken JSON are skipped.
 */
export function parseSse(buffer: string): { events: IngestEvent[]; rest: string } {
  const parts = buffer.split(/\r?\n\r?\n/)
  const rest = parts.pop() ?? ''
  const events: IngestEvent[] = []
  for (const block of parts) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n')
    if (!data) continue
    try {
      const ev = JSON.parse(data) as IngestEvent
      if (ev && typeof ev.type === 'string') events.push(ev)
    } catch { /* skip a broken line */ }
  }
  return { events, rest }
}

/** The folder name the file endpoint expects: the last path segment of `data/mock/<stamp>`. */
export function mockFolderName(folder: string): string {
  return folder.split(/[\\/]+/).filter(Boolean).pop() ?? ''
}

const json = { 'Content-Type': 'application/json' }
const enc = encodeURIComponent

export function uploadFiles(files: File[], slow = false): Promise<{ run_id: string; files: string[] }> {
  const form = new FormData()
  for (const f of files) form.append('files', f, f.name)
  // the custom header makes the browser send a preflight, which the backend answers only for its own front end
  return request(`/ingest/upload${slow ? '?slow=true' : ''}`, { method: 'POST', headers: { 'X-Requested-With': 'backend-digger' }, body: form })
}
export const getSources = () => request<LiveSource[]>('/ingest/sources')
export const getDocuments = (status?: string) => request<LiveDocument[]>(`/ingest/documents${status ? `?status=${enc(status)}` : ''}`)
export const reindex = (body: { doc_ids?: string[]; files?: string[]; force?: boolean; slow?: boolean }) =>
  request<ReindexResult>('/ingest/reindex', { method: 'POST', headers: json, body: JSON.stringify(body) })
export const removeDocument = (id: string) => request<{ deleted: string; chunks: number }>(`/ingest/documents/${enc(id)}`, { method: 'DELETE' })
export const getFeeds = (limit: number, offset: number) => request<Feed[]>(`/ingest/feeds?limit=${limit}&offset=${offset}`)
/** A chunk the safety scan flagged. It is held out of the index (no vector); the map draws a stand-in dot beside its neighbour. */
export interface ChunkFlag { file: string; chunk_index: number | null; rule: string; location?: string | null; excerpt?: string; run_id?: string }
/** Read-only: flags that still describe the files (latest chunking run per file). */
export const getFlags = () => request<ChunkFlag[]>('/ingest/flags')
const flagCall = (action: 'release' | 'delete', f: Pick<ChunkFlag, 'file' | 'chunk_index'>) =>
  request<unknown>(`/ingest/flags/${action}`, { method: 'POST', headers: json, body: JSON.stringify({ file: f.file, chunk_index: f.chunk_index }) })
/** Put one flagged chunk into the index anyway. The backend rebuilds it from the kept original; it refuses when the file changed since (re-index instead). */
export const releaseFlag = (f: Pick<ChunkFlag, 'file' | 'chunk_index'>) => flagCall('release', f)
/** Clear one flag; the chunk stays out of the index. */
export const deleteFlag = (f: Pick<ChunkFlag, 'file' | 'chunk_index'>) => flagCall('delete', f)
export const getRuns = () => request<Array<{ run_id: string; started_at: string; status: string; name?: string }>>('/ingest/runs')

const CONNECTION_LOST = 'Connection lost while following the run. It may still be running on the backend. Reload the page to check.'

/**
 * The events of one run, from its start; ends after `ingest_done`. Throws when the stream cannot be opened.
 * A stream that closes without `ingest_done` is a lost connection when the run is still listed as running; a replay of a finished run ends normally.
 */
export async function* streamRunEvents(runId: string, signal?: AbortSignal): AsyncGenerator<IngestEvent> {
  let res: Response
  try {
    res = await authFetch(`${DEV_API_URL}/ingest/runs/${enc(runId)}/events`, { signal, headers: { Accept: 'text/event-stream' } })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new Error('The backend is not reachable.')
  }
  if (!res.ok || !res.body) throw new Error(res.status === 404 ? 'The run was not found.' : `Could not follow the run (HTTP ${res.status}).`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const { events, rest } = parseSse(buffer)
      buffer = rest
      for (const ev of events) {
        yield ev
        if (ev.type === 'ingest_done') return
      }
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new Error(CONNECTION_LOST)
  } finally {
    void reader.cancel().catch(() => undefined)
  }
  if (!(await runIsFinished(runId))) throw new Error(CONNECTION_LOST)
}

/** True only when the backend lists the run and it is no longer running (a replay); an unreachable backend counts as not finished. */
async function runIsFinished(runId: string): Promise<boolean> {
  try {
    const run = (await getRuns()).find((r) => r.run_id === runId)
    return !!run && run.status !== 'running'
  } catch {
    return false
  }
}

/** Generate mock data on the backend (some files carry bugs on purpose; `buggy_chance` is a percent, 0..100). */
export const feedMock = (buggyChance: number) =>
  request<MockResult>('/ingest/mock', { method: 'POST', headers: json, body: JSON.stringify({ buggy_chance: buggyChance }) })

/** Ask the backend to show a generated folder in the file manager (`folder` as the API returned it). Never ingests. */
export const openMockFolder = (folder: string) =>
  request<{ opened: boolean }>('/ingest/mock/open', { method: 'POST', headers: json, body: JSON.stringify({ folder: mockFolderName(folder) }) })

/** One generated file as a `File`, ready for the normal upload. `folder` is the full path as the API returned it. */
export async function getMockFile(folder: string, name: string): Promise<File> {
  let res: Response
  try {
    res = await authFetch(`${DEV_API_URL}/ingest/mock/file?folder=${enc(mockFolderName(folder))}&name=${enc(name)}`)
  } catch {
    throw new Error('The backend is not reachable.')
  }
  if (!res.ok) throw new Error(`Could not fetch ${name} (HTTP ${res.status}).`)
  return new File([await res.blob()], name)
}

const trimBase = (base: string) => base.replace(/\/+$/, '')

/** Link to the original file served by the backend. */
export function rawFileUrl(base: string, rawPath: string): string {
  return `${trimBase(base)}/ingest/raw/file?path=${encodeURIComponent(rawPath)}`
}

/** Link to error.json inside a failed-copy folder (the backend serves single files only). */
export function failedErrorUrl(base: string, failedDir: string): string {
  return `${trimBase(base)}/ingest/failed/file?path=${encodeURIComponent(`${failedDir.replace(/\/+$/, '')}/error.json`)}`
}

/** Where a feed file's original or failed copy can be opened directly; null when there is no backend to serve it (demo data). */
export function feedFileHref(kind: 'original' | 'failed', path: string): string | null {
  if (!devApiEnabled()) return null
  return kind === 'original' ? rawFileUrl(DEV_API_URL, path) : failedErrorUrl(DEV_API_URL, path)
}

/** What a merge would do (and what it did): chunks of the dropped document that are copies are deleted, its unique chunks move to the kept one. */
export interface MergeCounts {
  chunks_moved: number
  chunks_dropped: number
  document_removed: boolean
  keep: { id: string; name: string; chunks_before: number; chunks_after: number }
  drop: { id: string; name: string; chunks: number }
}
const mergeCall = (body: object) => request<MergeCounts & { dry_run: boolean }>('/ingest/documents/merge', { method: 'POST', headers: json, body: JSON.stringify(body) })
/** Preview: nothing is written. */
export const previewMerge = (keepId: string, dropId: string) => mergeCall({ keep_id: keepId, drop_id: dropId, dry_run: true })
/** The real merge; `expected` must be the counts of the preview the owner confirmed (the backend refuses if the documents changed since). */
export const mergeDocuments = (keepId: string, dropId: string, expected: Pick<MergeCounts, 'chunks_moved' | 'chunks_dropped'>) =>
  mergeCall({ keep_id: keepId, drop_id: dropId, dry_run: false, expected: { chunks_moved: expected.chunks_moved, chunks_dropped: expected.chunks_dropped } })

/** What removing or merging chunk pairs does (and did). `chunks_removed` counts the chunks deleted; a merge also folds their text into the kept chunk. */
export interface ChunkDedupeCounts {
  dry_run: boolean
  action: 'remove' | 'merge'
  chunks_removed: number
  chunks_merged: number
  skipped: number
  documents_changed: number
}
export interface ChunkPairRef { keep_id: string; drop_id: string }
const dedupeCall = (body: object) => request<ChunkDedupeCounts>('/ingest/chunks/dedupe', { method: 'POST', headers: json, body: JSON.stringify(body) })
/** Preview: nothing is written. */
export const previewChunkDedupe = (action: 'remove' | 'merge', pairs: ChunkPairRef[]) => dedupeCall({ action, pairs, dry_run: true })
/** The real run; `expectedRemoved` must be `chunks_removed` of the preview the owner confirmed (the backend refuses if the chunks changed since). */
export const runChunkDedupe = (action: 'remove' | 'merge', pairs: ChunkPairRef[], expectedRemoved: number) =>
  dedupeCall({ action, pairs, dry_run: false, expected_removed: expectedRemoved })

/** What removing a whole source (folder) would delete. `indexing` lists files being indexed right now; `blocked` is true while there are any. */
export interface FolderRemovalPreview {
  name: string
  documents: number
  chunks: number
  keyword_rows: number
  flags: number
  errors: number
  raw_files: number
  failed_folders: number
  runs: number
  testset_questions: number
  indexing: string[]
  blocked: boolean
}
/** Read-only; the backend answers 404 when the folder has nothing. */
export const previewFolderRemoval = (name: string) => request<FolderRemovalPreview>(`/ingest/folders/removal-preview?name=${enc(name)}`)
/** Starts the background removal. `expected` must be `documents` and `chunks` of the preview the owner confirmed (the backend refuses with 409 if they changed since). */
export const removeFolder = (name: string, confirmName: string, expected: Pick<FolderRemovalPreview, 'documents' | 'chunks'>) =>
  request<{ job_id: string }>('/ingest/folders/remove', { method: 'POST', headers: json, body: JSON.stringify({ name, confirm_name: confirmName, expected: { documents: expected.documents, chunks: expected.chunks } }) })

/** A background job of the backend (`core/jobs.py`). For a folder removal `done` / `total` count documents removed and `message` names the step. */
export interface Job {
  id: string
  kind: string
  status: 'running' | 'done' | 'failed'
  done: number
  total: number
  message: string
  result: Record<string, unknown> | null
  error: string | null
  started_at: string | number
  updated_at: string | number
}
/** 404 (`ApiError.status`) means the backend does not know the job, e.g. after a restart. */
export const getJob = (id: string) => request<Job>(`/jobs/${enc(id)}`)

/** One unit of the duplicates background job; `label` is what the failure list calls it. */
export type DedupeItem =
  | { kind: 'remove_document'; doc_id: string; label: string }
  | { kind: 'merge_documents'; keep_id: string; drop_id: string; expected: Pick<MergeCounts, 'chunks_moved' | 'chunks_dropped'>; label: string }
  /** at most 100 pairs; `expected_removed` is `chunks_removed` of the preview the owner confirmed */
  | { kind: 'chunks'; action: 'remove' | 'merge'; pairs: ChunkPairRef[]; expected_removed: number; label: string }
export type DedupeJobState = 'queued' | 'running' | 'done' | 'done_with_failures'
/** Counts are single actions (a `chunks` item counts its pairs); `left = total - done - failed`. */
export interface DedupeJob {
  id: string
  state: DedupeJobState
  total: number
  done: number
  failed: number
  left: number
  failures: Array<{ label: string; message: string; count: number }>
  /** documents already gone (a merge reports the document it dropped) */
  removed_doc_ids: string[]
  /** chunk ids already deleted (the drop id of each pair that ran) */
  removed_chunk_ids: string[]
  created_at: string
  finished_at: string | null
}

/** A failed duplicates-job call. `status` is the HTTP status; `jobId` is set on 409, the job that is already running. */
export class DedupeJobError extends Error {
  readonly status: number
  readonly jobId: string | null
  constructor(message: string, status: number, jobId: string | null = null) {
    super(message)
    this.name = 'DedupeJobError'
    this.status = status
    this.jobId = jobId
  }
}

async function dedupeJobCall<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await authFetch(`${DEV_API_URL}/ingest/dedupe-jobs${path}`, init)
  } catch {
    throw new Error('The backend is not reachable.')
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`
    try {
      const body = (await res.json()) as { detail?: unknown }
      if (typeof body.detail === 'string') detail = body.detail
    } catch { /* keep the status */ }
    throw new DedupeJobError(detail, res.status, res.status === 409 ? res.headers.get('X-Job-Id') : null)
  }
  return res.status === 204 ? (null as T) : ((await res.json()) as T)
}

/** Queue the work on the backend (one job at a time: 409 when one is queued or running, see `DedupeJobError.jobId`). */
export const startDedupeJob = (items: DedupeItem[]) => dedupeJobCall<DedupeJob>('', { method: 'POST', headers: json, body: JSON.stringify({ items }) })
/** The queued or running job, or null. */
export const getActiveDedupeJob = () => dedupeJobCall<DedupeJob | null>('/active')
/** One job by id; 404 (`DedupeJobError.status`) when the backend does not know it any more (it restarted). */
export const getDedupeJob = (id: string) => dedupeJobCall<DedupeJob>(`/${enc(id)}`)
