/** Shapes of the Data sources API (backend api/routers/ingest_live.py). */
export type LiveDocStatus = 'indexed' | 'indexing' | 'failed' | 'stale'

export interface LiveSource {
  id: string
  kind: string
  name: string
  documents: number
  chunks: number
  failed: number
  stale_docs: number
  stale: boolean
  status: LiveDocStatus
  last_indexed: string | null
}

export interface LiveDocument {
  id: string
  name: string
  source: string
  source_id: string
  type: string | null
  size: number | null
  chunks: number
  status: LiveDocStatus
  updated_at: string | null
  /** when the file last failed (failed files have no index date); null otherwise */
  failed_at?: string | null
  error: string | null
  last_run_id: string | null
}

export interface ReindexResult { run_id: string; run_ids: string[]; files: string[]; skipped: Array<{ doc_id: string; name: string; reason: string }> }

export interface MockFile { name: string; kind: string; supported: boolean }
export interface MockResult { folder: string; prompt: string; files: MockFile[]; expected: string; counts?: Record<string, unknown> }
