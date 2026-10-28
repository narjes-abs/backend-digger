/** Real calls of the Data sources page (backend api/routers/ingest_live.py). */
import { DEV_API_URL, request } from '../../../../api/dev-real'
import type { Feed, IngestEvent } from '../../../../api/dev-types'
import { mockFolderName, parseSse } from './ingest-logic'
import type { LiveDocument, LiveSource, MockResult, ReindexResult } from './ingest-logic'

const json = { 'Content-Type': 'application/json' }
const enc = encodeURIComponent

export function uploadFiles(files: File[], slow = false): Promise<{ run_id: string; files: string[] }> {
  const form = new FormData()
  for (const f of files) form.append('files', f, f.name)
  return request(`/ingest/upload${slow ? '?slow=true' : ''}`, { method: 'POST', body: form })
}
export const getSources = () => request<LiveSource[]>('/ingest/sources')
export const getDocuments = (status?: string) => request<LiveDocument[]>(`/ingest/documents${status ? `?status=${enc(status)}` : ''}`)
export const reindex = (body: { doc_ids?: string[]; files?: string[]; force?: boolean; slow?: boolean }) =>
  request<ReindexResult>('/ingest/reindex', { method: 'POST', headers: json, body: JSON.stringify(body) })
export const removeDocument = (id: string) => request<{ deleted: string; chunks: number }>(`/ingest/documents/${enc(id)}`, { method: 'DELETE' })
export const getFeeds = (limit: number, offset: number) => request<Feed[]>(`/ingest/feeds?limit=${limit}&offset=${offset}`)
export const getRuns = () => request<Array<{ run_id: string; started_at: string; status: string; name?: string }>>('/ingest/runs')

/** The events of one run, from its start; ends after `ingest_done`. Throws when the stream cannot be opened. */
export async function* streamRunEvents(runId: string, signal?: AbortSignal): AsyncGenerator<IngestEvent> {
  let res: Response
  try {
    res = await fetch(`${DEV_API_URL}/ingest/runs/${enc(runId)}/events`, { signal, headers: { Accept: 'text/event-stream' } })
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
  } finally {
    void reader.cancel().catch(() => undefined)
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
    res = await fetch(`${DEV_API_URL}/ingest/mock/file?folder=${enc(mockFolderName(folder))}&name=${enc(name)}`)
  } catch {
    throw new Error('The backend is not reachable.')
  }
  if (!res.ok) throw new Error(`Could not fetch ${name} (HTTP ${res.status}).`)
  return new File([await res.blob()], name)
}
