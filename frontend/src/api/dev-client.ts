// Developer-console client: one interface (DevClient in dev-types.ts), mock implementation here.
// Real mode is not built yet: createDevClient() always returns the mock (same switch name as the chat client).
import overviewJson from '../../../mocks/dev/overview.json'
import sourcesJson from '../../../mocks/dev/sources.json'
import documentsJson from '../../../mocks/dev/documents.json'
import feedsJson from '../../../mocks/dev/feeds.json'
import runJson from '../../../mocks/dev/run.json'
import pipelineJson from '../../../mocks/dev/pipeline-schema.json'
import profilesJson from '../../../mocks/dev/profiles.json'
import testsetJson from '../../../mocks/dev/testset.json'
import testResultsJson from '../../../mocks/dev/test-results.json'
import playgroundJson from '../../../mocks/dev/playground.json'
import reportsJson from '../../../mocks/dev/reports.json'
import logsIndexJson from '../../../mocks/dev/logs-index.json'
import ingestLog from '../../../mocks/logs/ingest.log?raw'
import retrievalLog from '../../../mocks/logs/retrieval.log?raw'
import agentLog from '../../../mocks/logs/agent.log?raw'
import apiLog from '../../../mocks/logs/api.log?raw'
import guardsLog from '../../../mocks/logs/guards.log?raw'
import { applyIngestEvent, countLevels, markInterrupted, mockNow, newRunRecord, parseLog, perHour } from './dev-logic'
import { INGEST_STAGES } from './dev-types'
import type {
  DevClient,
  DocumentItem,
  Feed,
  IngestDoneData,
  IngestErrorData,
  IngestEvent,
  IngestInput,
  IngestProgressData,
  IngestRunRecord,
  IngestStage,
  LogArea,
  LogsIndexData,
  OverviewData,
  PipelineSchema,
  PlaygroundData,
  Profile,
  ReportsData,
  RunScript,
  SourceItem,
  TestQuestion,
  TestRun,
  TimeRange,
} from './dev-types'

/** Every key this client writes starts with this prefix; reset() removes only these. */
export const DEV_STORAGE_PREFIX = 'backend-digger-dev-'
const STATE_KEY = `${DEV_STORAGE_PREFIX}state`

const RAW_LOGS: Record<LogArea, string> = {
  ingest: ingestLog,
  retrieval: retrievalLog,
  agent: agentLog,
  api: apiLog,
  guards: guardsLog,
}

interface DemoState {
  profiles: Profile[]
  lastRun: IngestRunRecord | null
  sources: SourceItem[]
  documents: DocumentItem[]
}

function initialState(): DemoState {
  return {
    profiles: structuredClone(profilesJson) as unknown as Profile[],
    lastRun: null,
    sources: structuredClone(sourcesJson) as unknown as SourceItem[],
    documents: structuredClone(documentsJson) as unknown as DocumentItem[],
  }
}

function loadState(): DemoState {
  const base = initialState()
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (!raw) return base
    const saved = JSON.parse(raw) as Partial<DemoState>
    return {
      profiles: Array.isArray(saved.profiles) && saved.profiles.length ? saved.profiles : base.profiles,
      lastRun: saved.lastRun ? markInterrupted(saved.lastRun) : null,
      sources: Array.isArray(saved.sources) ? saved.sources : base.sources,
      documents: Array.isArray(saved.documents) ? saved.documents : base.documents,
    }
  } catch {
    return base // storage unavailable or damaged: start from the mock files
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })

const delay = () => sleep(80 + Math.random() * 140)

type Planned = { type: 'ingest_progress'; data: IngestProgressData } | { type: 'ingest_error'; data: IngestErrorData }

interface FileScript {
  file: string
  chunks: number
  fail?: { stage: IngestStage; code: string; message: string }
}

const FILE_KINDS = new Set(['json', 'latex', 'text', 'pdf', 'swagger_url', 'postman_url'])

function scriptFor(inputs: IngestInput[]): FileScript[] {
  const demo = (runJson as unknown as RunScript).run_files
  return inputs.map((i) => {
    const known = demo.find((d) => d.name === i.name)
    if (known) return { file: i.name, chunks: known.chunks, fail: known.fail }
    if (!FILE_KINDS.has(i.kind)) {
      return { file: i.name, chunks: 0, fail: { stage: 'loading', code: 'unsupported_type', message: `Unsupported file type: ${i.kind}` } }
    }
    return { file: i.name, chunks: Math.max(3, Math.round(i.size_kb / 2.5)) }
  })
}

/** Planned events for one file, from `fromStage` on (a retry starts at the failed stage). */
function planFile(s: FileScript, fromStage: IngestStage = 'received', failing = true): Planned[] {
  const out: Planned[] = []
  const p = (stage: IngestStage, status: IngestProgressData['status'], done: number, total: number, message: string): void => {
    out.push({ type: 'ingest_progress', data: { file: s.file, stage, status, done, total, message } })
  }
  const labels: Record<IngestStage, string> = {
    received: 'File received', loading: 'Loading', chunking: 'Chunking', embedding: 'Embedding',
    writing_vectors: 'Writing to the vector store', saving: 'Saving the document record',
  }
  for (const stage of INGEST_STAGES.slice(INGEST_STAGES.indexOf(fromStage))) {
    if (stage === 'received') { p(stage, 'done', 0, 0, labels[stage]); continue }
    p(stage, 'running', 0, stage === 'embedding' || stage === 'chunking' || stage === 'writing_vectors' ? s.chunks : 0, labels[stage])
    if (failing && s.fail?.stage === stage) {
      p(stage, 'failed', 0, 0, `${labels[stage]} failed: ${s.fail.message}`)
      out.push({ type: 'ingest_error', data: { file: s.file, code: s.fail.code, message: s.fail.message } })
      return out
    }
    if (stage === 'embedding') {
      for (const f of [0.35, 0.7]) p(stage, 'running', Math.round(s.chunks * f), s.chunks, `Embedding ${Math.round(s.chunks * f)} / ${s.chunks} chunks`)
      p(stage, 'done', s.chunks, s.chunks, `Embedded ${s.chunks} chunks`)
    } else {
      p(stage, 'done', stage === 'chunking' || stage === 'writing_vectors' ? s.chunks : 0, stage === 'chunking' || stage === 'writing_vectors' ? s.chunks : 0, labels[stage])
    }
  }
  return out
}

function recomputeSummary(r: IngestRunRecord): IngestDoneData {
  const ok = r.files.filter((f) => !f.error)
  return { files: r.files.length, chunks: ok.reduce((a, f) => a + f.stages.embedding.total, 0), failed: r.files.length - ok.length }
}

export function createMockDevClient(): DevClient {
  let state = loadState()
  let runCounter = 0

  const save = () => {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state))
    } catch {
      /* storage unavailable: the demo state just is not remembered */
    }
  }

  /** Mirror a run record into the documents and the "Uploaded files" source. */
  const syncDocuments = (record: IngestRunRecord) => {
    const stamp = mockNow().toISOString()
    for (const f of record.files) {
      const done = INGEST_STAGES.every((s) => f.stages[s].status === 'done')
      const status = f.error ? 'failed' : done ? 'indexed' : 'indexing'
      const doc: Partial<DocumentItem> = {
        chunks: f.error ? 0 : f.stages.embedding.total,
        status,
        updated_at: stamp,
        error: f.error ? `${f.error.code}: ${f.error.message}` : undefined,
      }
      const existing = state.documents.find((d) => d.name === f.file)
      if (existing) Object.assign(existing, doc)
      else state.documents.push({ id: `doc-u-${state.documents.length + 1}`, name: f.file, source_id: 'src-up', ...doc } as DocumentItem)
    }
    const up = state.sources.find((s) => s.id === 'src-up')
    if (up) {
      const mine = state.documents.filter((d) => d.source_id === 'src-up')
      up.documents = mine.length
      up.chunks = mine.reduce((a, d) => a + d.chunks, 0)
      up.last_indexed = stamp
    }
  }

  async function* stream(plans: Planned[][], record: IngestRunRecord, signal?: AbortSignal): AsyncGenerator<IngestEvent> {
    const sessionId = `ingest-${++runCounter}`
    let seq = 0
    const queues = plans.map((q) => [...q])
    const emit = (e: Planned | { type: 'ingest_done'; data: IngestDoneData }): IngestEvent => {
      const ev = { v: 1, session_id: sessionId, seq: seq++, type: e.type, data: e.data } as IngestEvent
      record = applyIngestEvent(record, ev, mockNow().toISOString())
      state.lastRun = record
      save()
      return ev
    }
    // files interleave one event at a time; one bad file never stops the rest
    while (queues.some((q) => q.length)) {
      for (const q of queues) {
        const next = q.shift()
        if (!next) continue
        await delay()
        if (signal?.aborted) return
        yield emit(next)
      }
    }
    await delay()
    if (signal?.aborted) return
    const done = recomputeSummary(record)
    yield emit({ type: 'ingest_done', data: { files: plans.length, chunks: done.chunks, failed: done.failed } })
    record = { ...record, summary: recomputeSummary(record) }
    syncDocuments(record)
    state.lastRun = record
    save()
  }

  const profileKind = (values: Record<string, unknown>) => (values['retrieval.mode'] === 'hybrid' ? 'hybrid-test' : 'default')

  return {
    async getOverview() {
      await delay()
      return structuredClone(overviewJson) as unknown as OverviewData
    },

    async listSources() {
      await delay()
      return structuredClone(state.sources)
    },
    async sourceAction(id, action) {
      await sleep(350)
      const s = state.sources.find((x) => x.id === id)
      if (s) {
        if (action === 'reindex') { s.status = 'indexed'; s.last_indexed = mockNow().toISOString() }
        else if (action === 'pause') s.status = 'paused'
        else if (action === 'resume') s.status = 'indexed'
        else if (action === 'remove') {
          state.sources = state.sources.filter((x) => x.id !== id)
          state.documents = state.documents.filter((d) => d.source_id !== id)
        }
        save()
      }
      return structuredClone(state.sources)
    },
    async addUrlSource({ kind, location, name }) {
      await sleep(500)
      const id = `src-new-${state.sources.length + 1}`
      const label = name?.trim() || location.replace(/^https?:\/\//, '').split('/')[0]
      const stamp = mockNow().toISOString()
      state.sources.push({ id, kind, name: label, location, documents: 1, chunks: 40, last_indexed: stamp, status: 'indexed' })
      state.documents.push({ id: `doc-n-${state.documents.length + 1}`, name: kind === 'git_repo' ? 'README.md' : 'openapi.json', source_id: id, chunks: 40, status: 'indexed', updated_at: stamp })
      save()
      return structuredClone(state.sources)
    },
    async listDocuments() {
      await delay()
      return structuredClone(state.documents)
    },

    async listFeeds({ limit, offset }) {
      await delay()
      const all = (feedsJson as unknown as Feed[]).slice().sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
      return structuredClone(all.slice(offset, offset + limit))
    },

    async getDemoIngestFiles() {
      await delay()
      return (runJson as unknown as RunScript).run_files.map(({ name, size_kb, kind }) => ({ name, size_kb, kind }))
    },
    startIngest(inputs, signal) {
      const scripts = scriptFor(inputs)
      const record = newRunRecord(`run-${Date.now()}`, mockNow().toISOString(), scripts.map((s) => s.file))
      state.lastRun = record
      for (const s of scripts) {
        // a file that is run again replaces its old document status
        const d = state.documents.find((x) => x.name === s.file)
        if (d) d.status = 'indexing'
      }
      save()
      return stream(scripts.map((s) => planFile(s)), record, signal)
    },
    retryIngestFile(file, signal) {
      const record = state.lastRun
      const fileState = record?.files.find((f) => f.file === file)
      if (!record || !fileState?.error) return stream([], record ?? newRunRecord('none', mockNow().toISOString(), []), signal)
      const from = fileState.error.stage
      const chunks = fileState.stages.embedding.total || Math.max(3, fileState.stages.chunking.total)
      const script: FileScript = { file, chunks: chunks || 20 }
      if (fileState.error.code === 'unsupported_type') script.fail = { stage: 'loading', code: 'unsupported_type', message: fileState.error.message }
      return stream([planFile(script, from)], record, signal)
    },
    async getLastIngestRun() {
      await delay()
      return state.lastRun ? structuredClone(markInterrupted(state.lastRun)) : null
    },

    async getPipelineSchema() {
      await delay()
      return structuredClone(pipelineJson) as unknown as PipelineSchema
    },
    async listProfiles() {
      await delay()
      return structuredClone(state.profiles)
    },
    async saveProfile(profile) {
      await sleep(200)
      const next = { ...profile, updated_at: mockNow().toISOString() }
      const i = state.profiles.findIndex((p) => p.id === profile.id)
      if (i >= 0) state.profiles[i] = next
      else state.profiles.push(next)
      save()
      return structuredClone(state.profiles)
    },
    async deleteProfile(id) {
      await sleep(200)
      if (state.profiles.length > 1) state.profiles = state.profiles.filter((p) => p.id !== id)
      save()
      return structuredClone(state.profiles)
    },

    async getTestSet() {
      await delay()
      return structuredClone(testsetJson) as unknown as TestQuestion[]
    },
    async runTests(profile) {
      await sleep(900)
      const canned = (testResultsJson as unknown as Record<string, TestRun>)[profileKind(profile.values)]
      return { ...structuredClone(canned), profile_id: profile.id, ran_at: mockNow().toISOString() }
    },
    async askPlayground(profile, question) {
      await sleep(700)
      const data = playgroundJson as unknown as PlaygroundData
      const q = question.toLowerCase()
      const hit = data.answers.find((a) => a.keywords.every((k) => q.includes(k))) ?? data.fallback
      return { profile_id: profile.id, question, answer: hit.answer, structured: structuredClone(hit.structured), trace: structuredClone(hit.trace) }
    },

    async getReports(range: TimeRange) {
      await delay()
      return structuredClone((reportsJson as unknown as Record<TimeRange, ReportsData>)[range])
    },

    async getLogIndex() {
      await delay()
      const idx = logsIndexJson as unknown as LogsIndexData
      return idx.areas.map((a) => {
        const entries = parseLog(RAW_LOGS[a.area])
        return { ...structuredClone(a), lines: entries.length, ...countLevels(entries), per_hour: perHour(entries, idx.now) }
      })
    },
    async getLogEntries(area) {
      await delay()
      return parseLog(RAW_LOGS[area])
    },
    async getRawLog(area) {
      await delay()
      return RAW_LOGS[area]
    },

    reset() {
      try {
        const keys: string[] = []
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)
          if (k?.startsWith(DEV_STORAGE_PREFIX)) keys.push(k)
        }
        keys.forEach((k) => localStorage.removeItem(k))
      } catch {
        /* storage unavailable: nothing to clear */
      }
      state = initialState()
    },
  }
}

export function createDevClient(): DevClient {
  // VITE_API_MODE is shared with the chat client; the real developer API does not exist yet, so every mode gets the mock.
  return createMockDevClient()
}
