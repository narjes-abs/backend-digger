/** Pure logic of the live Data sources page: summary and verdict, filters, upload checks, SSE parsing. */
import type { IngestEvent } from '../../../../api/dev-types'

/** Days after which an indexed document counts as stale; matches the backend default (STALE_DAYS). */
export const STALE_DAYS = 7

export type LiveDocStatus = 'indexed' | 'indexing' | 'failed' | 'stale'
export const LIVE_DOC_STATUSES: LiveDocStatus[] = ['indexed', 'indexing', 'failed', 'stale']
export type DocFilter = 'all' | LiveDocStatus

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
  error: string | null
  last_run_id: string | null
}

export interface ReindexResult { run_id: string; run_ids: string[]; files: string[]; skipped: Array<{ doc_id: string; name: string; reason: string }> }

export interface Summary { documents: number; chunks: number; sources: number; stale: number; failing: number; indexing: number }
export interface Verdict { tone: 'ok' | 'warn' | 'bad'; text: string }

/** Days since each indexed source was last indexed (one decimal), oldest first; sources never indexed are left out. */
export function sourceAges(sources: LiveSource[], now: Date): Array<{ name: string; days: number; stale: boolean }> {
  return sources
    .flatMap((x) => (x.last_indexed ? [{ name: x.name, days: Math.max(0, Math.round(((now.getTime() - new Date(x.last_indexed).getTime()) / 86_400_000) * 10) / 10), stale: x.stale }] : []))
    .sort((a, b) => b.days - a.days)
}

export function summarize(sources: LiveSource[], docs: LiveDocument[]): Summary {
  const count = (s: LiveDocStatus) => docs.filter((d) => d.status === s).length
  return {
    documents: docs.length,
    chunks: docs.reduce((n, d) => n + d.chunks, 0),
    sources: sources.length,
    stale: count('stale'),
    failing: count('failed'),
    indexing: count('indexing'),
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** One line that says whether the knowledge base is in good shape, worst problem first. */
export function verdict(s: Summary, staleDays = STALE_DAYS): Verdict {
  if (s.documents === 0) return { tone: 'warn', text: 'Nothing is indexed yet. Add files below to build the knowledge base.' }
  if (s.failing > 0) {
    const one = s.failing === 1
    return { tone: 'bad', text: `${plural(s.failing, 'document')} ${one ? 'is' : 'are'} failing, so ${one ? 'its' : 'their'} content is missing from answers. Re-index or fix ${one ? 'it' : 'them'} first.` }
  }
  if (s.stale > 0) return { tone: 'warn', text: `Everything indexed works, but ${plural(s.stale, 'document')} ${s.stale === 1 ? 'is' : 'are'} older than ${staleDays} days. Re-index to refresh.` }
  if (s.indexing > 0) return { tone: 'ok', text: `${plural(s.indexing, 'document')} being indexed now; the rest is up to date.` }
  return { tone: 'ok', text: s.documents === 1 ? 'The only document is indexed and fresh.' : `All ${s.documents} documents are indexed and fresh.` }
}

export function filterDocs(docs: LiveDocument[], status: DocFilter, query = ''): LiveDocument[] {
  const q = query.trim().toLowerCase()
  return docs.filter((d) => (status === 'all' || d.status === status) && (q === '' || d.name.toLowerCase().includes(q)))
}

/** Counts per status for the filter labels ("failed (2)"). */
export function statusCounts(docs: LiveDocument[]): Record<DocFilter, number> {
  const out: Record<DocFilter, number> = { all: docs.length, indexed: 0, indexing: 0, failed: 0, stale: 0 }
  for (const d of docs) out[d.status] += 1
  return out
}

/** Extensions the backend loaders accept (core/ingest/loaders). */
export const UPLOAD_EXTENSIONS = ['json', 'md', 'txt', 'tex', 'pdf']

export function isUploadable(name: string): boolean {
  const i = name.lastIndexOf('.')
  return i > 0 && UPLOAD_EXTENSIONS.includes(name.slice(i + 1).toLowerCase())
}

/** Ids of all documents of one source (a source is re-indexed as a whole). */
export function docIdsOfSource(docs: LiveDocument[], sourceId: string): string[] {
  return docs.filter((d) => d.source_id === sourceId).map((d) => d.id)
}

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

export interface MockFile { name: string; kind: string; supported: boolean }
export interface MockResult { folder: string; prompt: string; files: MockFile[]; expected: string; counts?: Record<string, unknown> }

export const DEFAULT_BUGGY_PERCENT = 30

/** Whole percent from a typed value, clamped to 0..100; empty or non-numeric text gives the default. */
export function clampPercent(value: string | number, fallback = DEFAULT_BUGGY_PERCENT): number {
  const n = typeof value === 'number' ? value : value.trim() === '' ? NaN : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(100, Math.max(0, Math.round(n)))
}

/** Names of the generated files that can be uploaded (the backend flags `supported`). */
export function pickSupported(files: MockFile[]): string[] {
  return files.filter((f) => f.supported).map((f) => f.name)
}

/** The folder name the file endpoint expects: the last path segment of `data/mock/<stamp>`. */
export function mockFolderName(folder: string): string {
  return folder.split(/[\\/]+/).filter(Boolean).pop() ?? ''
}

/** One status line after generation: folder, prompt, file counts and where EXPECTED.txt is. */
export function mockSummary(r: MockResult): { tone: 'ok' | 'bad'; text: string } {
  const used = pickSupported(r.files).length
  const skipped = r.files.length - used
  const text = `Folder ${r.folder}, prompt ${r.prompt}: ${plural(r.files.length, 'file')} generated, ${skipped} skipped as unsupported. ${r.expected || 'EXPECTED.txt'} is in the folder.`
  return { tone: used > 0 ? 'ok' : 'bad', text: used > 0 ? text : `${text} Nothing to upload.` }
}
