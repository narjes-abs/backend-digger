import type { IngestFileState, IngestStage, IngestStatus } from '../../../../api/dev-types'

/** 1-based line number of the first (or last) line containing `needle`, or undefined. */
export function findLogLine(text: string, needle: string, last = false): number | undefined {
  const lines = text.split('\n')
  let found: number | undefined
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      found = i + 1
      if (!last) return found
    }
  }
  return found
}

/** Maps a file name to the ingest kind the client expects (unknown extensions are passed on and fail at "loading"). */
export function kindFromName(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  if (ext === 'json') return 'json'
  if (ext === 'tex' || ext === 'latex') return 'latex'
  if (ext === 'txt' || ext === 'md' || ext === 'text') return 'text'
  if (ext === 'pdf') return 'pdf'
  return ext || 'unknown'
}

export const SUPPORTED_KINDS = ['json', 'latex', 'text', 'pdf']

/** True for http(s) URLs only. */
export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

const LABELS: Record<IngestStage, Record<IngestStatus, string>> = {
  received: { waiting: 'Receive file', running: 'Receiving file', done: 'File received', failed: 'Receiving' },
  loading: { waiting: 'Load file', running: 'Loading file', done: 'Loaded', failed: 'Loading' },
  chunking: { waiting: 'Split into chunks', running: 'Splitting into chunks', done: 'Split into chunks', failed: 'Chunking' },
  embedding: { waiting: 'Embed chunks', running: 'Embedding', done: 'Embedded', failed: 'Embedding' },
  writing_vectors: { waiting: 'Write to vector store', running: 'Writing to vector store', done: 'Written to vector store', failed: 'Writing vectors' },
  saving: { waiting: 'Save document record', running: 'Saving document record', done: 'Saved', failed: 'Saving' },
}

/** The line shown for one stage, as in contract.md ("Embedding 120 / 340 chunks", "Saving failed"). */
export function stageLine(stage: IngestStage, s: IngestFileState['stages'][IngestStage]): string {
  const base = LABELS[stage][s.status]
  const counts = stage === 'embedding' || stage === 'writing_vectors' || stage === 'chunking'
  if (s.status === 'running' && counts && s.total > 0) return `${base} ${s.done} / ${s.total} chunks`
  if (s.status === 'done' && counts && s.total > 0) return `${base} · ${s.total} chunks`
  if (s.status === 'failed') return `${base} failed`
  return base
}

export type FileOutcome = 'failed' | 'running' | 'done' | 'waiting'

export function fileOutcome(f: IngestFileState): FileOutcome {
  const all = Object.values(f.stages)
  if (all.some((s) => s.status === 'failed')) return 'failed'
  if (all.every((s) => s.status === 'done')) return 'done'
  if (all.some((s) => s.status === 'running' || s.status === 'done')) return 'running'
  return 'waiting'
}

/** Chunks of a file: the largest count any stage reported. */
export function fileChunks(f: IngestFileState): number {
  return Math.max(0, ...Object.values(f.stages).map((s) => s.total))
}
