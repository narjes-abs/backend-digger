/** Pure data logic behind the animated ingest "orb" view of one run. */
import { INGEST_STAGES } from '../../../../api/dev-types'
import type { IngestFileState, IngestRunRecord, IngestStage } from '../../../../api/dev-types'
import { fileChunks, fileOutcome, kindFromName } from './helpers'

export type OrbPhase = 'idle' | 'working' | 'finished'
export type RingState = 'done' | 'active' | 'waiting' | 'failed'
export interface OrbSource { kind: string; label: string; count: number }
export interface OrbCounts { files: number; saved: number; failed: number; running: number; queued: number; chunks: number }
export interface FailedStageEntry { stage: IngestStage; label: string; count: number; firstFile: string }
export type OrbTarget = { kind: 'section'; id: string } | { kind: 'log'; file?: string }
export interface OrbOutput { id: string; label: string; value: string; tone: 'ok' | 'bad' | 'neutral'; target: OrbTarget }

const STAGE_LABELS: Record<IngestStage, string> = {
  received: 'Received',
  loading: 'Loading',
  chunking: 'Chunking',
  embedding: 'Embedding',
  writing_vectors: 'Vectors',
  saving: 'Saving',
}

const KIND_LABELS: Record<string, string> = { json: 'JSON', latex: 'LaTeX', text: 'Text', pdf: 'PDF', api: 'API URLs' }
const KIND_ORDER = ['json', 'latex', 'pdf', 'text', 'api']

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function orbPhase(run: IngestRunRecord | null, running: boolean): OrbPhase {
  if (!run || run.files.length === 0) return 'idle'
  if (run.summary || run.finished_at) return 'finished'
  if (!running && run.files.every((f) => ['done', 'failed'].includes(fileOutcome(f)))) return 'finished'
  return 'working'
}

/** The stage a failed file failed at: the stage marked failed, else the one on its error. */
function failedStage(f: IngestFileState): IngestStage | undefined {
  return INGEST_STAGES.find((s) => f.stages[s].status === 'failed') ?? f.error?.stage
}

export function orbRing(run: IngestRunRecord): Record<IngestStage, RingState> {
  const out = {} as Record<IngestStage, RingState>
  const ok = run.files.filter((f) => fileOutcome(f) !== 'failed')
  for (const s of INGEST_STAGES) {
    if (run.files.some((f) => f.stages[s].status === 'running')) out[s] = 'active'
    else if (run.files.some((f) => failedStage(f) === s)) out[s] = 'failed'
    else if (run.files.length > 0 && ok.every((f) => f.stages[s].status === 'done')) out[s] = 'done'
    else out[s] = 'waiting'
  }
  return out
}

const isUrl = (name: string) => /^https?:\/\//i.test(name.trim())

export function sourceKind(name: string): string {
  return isUrl(name) ? 'api' : kindFromName(name)
}

function sourceLabel(kind: string): string {
  if (KIND_LABELS[kind]) return KIND_LABELS[kind]
  return kind === 'unknown' ? 'Other' : kind.toUpperCase()
}

export function orbSources(run: IngestRunRecord): OrbSource[] {
  const counts = new Map<string, number>()
  for (const f of run.files) {
    const k = sourceKind(f.file)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const rank = (k: string) => {
    const i = KIND_ORDER.indexOf(k)
    return i === -1 ? KIND_ORDER.length : i
  }
  return [...counts.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([kind, count]) => ({ kind, label: sourceLabel(kind), count }))
}

export function orbCounts(run: IngestRunRecord): OrbCounts {
  const out: OrbCounts = { files: run.files.length, saved: 0, failed: 0, running: 0, queued: 0, chunks: 0 }
  for (const f of run.files) {
    const o = fileOutcome(f)
    if (o === 'done') {
      out.saved += 1
      out.chunks += fileChunks(f)
    } else if (o === 'failed') out.failed += 1
    else if (o === 'running') out.running += 1
    else out.queued += 1
  }
  return out
}

export function failedByStage(run: IngestRunRecord): FailedStageEntry[] {
  const out: FailedStageEntry[] = []
  for (const stage of INGEST_STAGES) {
    const hits = run.files.filter((f) => fileOutcome(f) === 'failed' && failedStage(f) === stage)
    if (hits.length > 0) out.push({ stage, label: STAGE_LABELS[stage], count: hits.length, firstFile: hits[0].file })
  }
  return out
}

export function orbOutputs(run: IngestRunRecord): OrbOutput[] {
  const c = orbCounts(run)
  const out: OrbOutput[] = []
  if (c.saved > 0) out.push({ id: 'saved', label: 'Saved', value: plural(c.saved, 'file'), tone: 'ok', target: { kind: 'section', id: 'ingest-documents' } })
  if (c.chunks > 0) out.push({ id: 'chunks', label: 'Chunks written', value: String(c.chunks), tone: 'ok', target: { kind: 'section', id: 'ingest-documents' } })
  for (const f of failedByStage(run)) {
    out.push({ id: `failed-${f.stage}`, label: `Failed · ${f.label}`, value: String(f.count), tone: 'bad', target: { kind: 'log', file: f.firstFile } })
  }
  out.push({ id: 'log', label: 'Run log', value: 'Open', tone: 'neutral', target: { kind: 'log' } })
  return out
}
