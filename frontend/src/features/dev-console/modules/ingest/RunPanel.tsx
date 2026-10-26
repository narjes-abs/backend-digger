import type { IngestFileState, IngestRunRecord } from '../../../../api/dev-types'
import { INGEST_STAGES } from '../../../../api/dev-types'
import { RawLogLink } from '../../components'
import { fileChunks, fileOutcome, stageLine } from './helpers'
import { fileLog, INGEST_LOG } from './logrefs'

function Icon({ status }: { status: string }) {
  if (status === 'done') return <span className="ingest-icon ingest-icon--done" aria-hidden="true">✓</span>
  if (status === 'failed') return <span className="ingest-icon" aria-hidden="true">✕</span>
  if (status === 'running') return <span className="ingest-icon" aria-hidden="true"><span className="ingest-spin" /></span>
  return <span className="ingest-icon" aria-hidden="true">○</span>
}

const STATUS_WORD: Record<string, string> = { done: 'Done', failed: 'Failed', running: 'Running', waiting: 'Waiting' }

function FileCard({ file, busy, onRetry }: { file: IngestFileState; busy: boolean; onRetry: (file: string) => void }) {
  const outcome = fileOutcome(file)
  const chunks = fileChunks(file)
  const tag = outcome === 'done' ? 'dc-tag--ok' : outcome === 'failed' ? 'dc-tag--bad' : ''
  return (
    <li className="ingest-file" data-outcome={outcome}>
      <div className="ingest-file__head">
        <span className="ingest-name">{file.file}</span>
        <span>
          <span className={`dc-tag ${tag}`}>{STATUS_WORD[outcome]}</span>{' '}
          {chunks > 0 && <RawLogLink log={fileLog(file.file)}>{chunks} chunks</RawLogLink>}
        </span>
      </div>
      <ol className="ingest-stages">
        {INGEST_STAGES.map((stage) => {
          const s = file.stages[stage]
          const failedHere = s.status === 'failed'
          return (
            <li key={stage} className="ingest-stage" data-status={s.status}>
              <Icon status={s.status} />
              <span>
                <span className="ingest-sr">{STATUS_WORD[s.status]}: </span>
                {stageLine(stage, s)}
                {failedHere && file.error ? `: ${file.error.message}` : ''}
              </span>
              {failedHere && (
                <>
                  {file.error && <span className="dc-tag dc-tag--bad">{file.error.code}</span>}
                  <button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={() => onRetry(file.file)} aria-label={`Retry ${file.file}`}>Retry</button>
                  <RawLogLink log={fileLog(file.file)}>Open raw log</RawLogLink>
                </>
              )}
            </li>
          )
        })}
      </ol>
    </li>
  )
}

export function RunPanel({ run, busy, onRetry }: { run: IngestRunRecord | null; busy: boolean; onRetry: (file: string) => void }) {
  if (!run) return <p className="dc-empty">No run yet. Add files or run the demo files to see progress here.</p>
  const failed = run.files.filter((f) => fileOutcome(f) === 'failed').length
  const doneCount = run.files.filter((f) => fileOutcome(f) === 'done').length
  const chunks = run.files.reduce((n, f) => n + (fileOutcome(f) === 'done' ? fileChunks(f) : 0), 0)
  const firstFailed = run.files.find((f) => fileOutcome(f) === 'failed')
  return (
    <div>
      <p className="ingest-summary" role="status" aria-live="polite">
        <span><RawLogLink log={INGEST_LOG}>{run.files.length} files</RawLogLink></span>
        <span>{doneCount} done</span>
        <span><RawLogLink log={INGEST_LOG}>{chunks} chunks</RawLogLink></span>
        <span>{failed > 0 ? <RawLogLink log={firstFailed ? fileLog(firstFailed.file) : INGEST_LOG}>{failed} failed</RawLogLink> : '0 failed'}</span>
        {!run.finished_at && !run.summary && busy && <span>Running…</span>}
      </p>
      <ul className="ingest-files" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {run.files.map((f) => <FileCard key={f.file} file={f} busy={busy} onRetry={onRetry} />)}
      </ul>
    </div>
  )
}
