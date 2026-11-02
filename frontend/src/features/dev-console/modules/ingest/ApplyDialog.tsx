import { useState } from 'react'
import { Callout, ConfirmDialog } from '../../../../design-system'
import type { ChunkPairRef, DedupeItem, MergeCounts } from '../../../../api/ingest-api'
import { pairLabels, planTotals, shortPath } from './map/dup-list'
import type { ApplyPlan, DupAction } from './map/dup-list'

/** One backend call for a batch of chunk pairs (at most 100, one job item): `expected` is the dry-run `chunks_removed` the confirmation shows; `error` when it could not be previewed (then it is not run). */
export interface ChunkOp { action: 'remove' | 'merge'; pairs: ChunkPairRef[]; expected: number; error?: string }

export interface ApplyReady {
  plan: ApplyPlan
  /** dry-run counts by dropped document id; a merge without an entry could not be previewed and is not run */
  previews: Record<string, MergeCounts>
  /** why a merge could not be previewed, by dropped document id */
  previewErrors: Record<string, string>
  /** chunk-level removals and merges ticked in the same list */
  chunkOps?: ChunkOp[]
}

interface Props extends ApplyReady {
  onClose: () => void
  /** queue the work as a background job; rejects when the backend refuses (e.g. a job is already running) */
  onStart: (items: DedupeItem[]) => Promise<void>
}

const label = (a: DupAction) => (a.kind === 'remove' ? `Remove ${shortPath(a.drop.name)}` : (() => { const [d, k] = pairLabels(a.drop.name, a.keep.name); return `Merge ${d} into ${k}` })())

/** The job's items, in order: document removals and merges first, then the chunk batches (each batch is one item). */
function dedupeItems(runnable: DupAction[], previews: Record<string, MergeCounts>, chunkRuns: ChunkOp[]): DedupeItem[] {
  return [
    ...runnable.map((a): DedupeItem => a.kind === 'remove'
      ? { kind: 'remove_document', doc_id: a.drop.id, label: label(a) }
      : { kind: 'merge_documents', keep_id: a.keep.id, drop_id: a.drop.id, expected: { chunks_moved: previews[a.drop.id].chunks_moved, chunks_dropped: previews[a.drop.id].chunks_dropped }, label: label(a) }),
    ...chunkRuns.map((o): DedupeItem => ({ kind: 'chunks', action: o.action, pairs: o.pairs, expected_removed: o.expected,
      label: `${o.action === 'remove' ? 'Remove' : 'Merge'} ${o.pairs.length} ${o.action === 'remove' ? 'duplicate' : 'close'} ${o.pairs.length === 1 ? 'chunk' : 'chunks'}` })),
  ]
}

/** One confirmation for the ticked rows' suggested actions. Apply queues them as one background job and closes; the list shows the progress. */
export function ApplyDialog({ plan, previews, previewErrors, chunkOps = [], onClose, onStart }: Props) {
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string>()
  const runnable = plan.actions.filter((a) => a.kind === 'remove' || previews[a.drop.id])
  const unpreviewed = plan.actions.filter((a) => a.kind === 'merge' && !previews[a.drop.id])
  const totals = planTotals({ ...plan, actions: runnable })
  const chunkRuns = chunkOps.filter((o) => !o.error && o.expected > 0)
  const chunkTotal = (action: ChunkOp['action']) => chunkRuns.filter((o) => o.action === action).reduce((n, o) => n + o.expected, 0)
  const steps = runnable.length + chunkRuns.length
  const merges = runnable.filter((a): a is Extract<DupAction, { kind: 'merge' }> => a.kind === 'merge')

  async function queue() {
    setStarting(true)
    setStartError(undefined)
    try {
      await onStart(dedupeItems(runnable, previews, chunkRuns))
      onClose()
    } catch (e) {
      setStartError(e instanceof Error ? e.message : 'Could not queue the work.')
    } finally {
      setStarting(false)
    }
  }

  return (
    <ConfirmDialog open title="Apply the suggested actions?" danger confirmLabel={starting ? 'Queueing…' : 'Apply'}
      confirmDisabled={starting || steps === 0} onCancel={() => { if (!starting) onClose() }} onConfirm={() => void queue()}>
      {totals.removals > 0 && <p><strong>{totals.removals} {totals.removals === 1 ? 'removal' : 'removals'}</strong> ({totals.removalChunks} chunks). {totals.uniqueLost > 0 ? <><strong>{totals.uniqueLost} unique chunks</strong> are in no other document and will be lost.</> : 'No unique chunk is lost.'}</p>}
      {merges.length > 0 && (
        <>
          <p><strong>{merges.length} {merges.length === 1 ? 'merge' : 'merges'}</strong>: the document with more chunks is kept.</p>
          <ul className="md-apply__list">
            {merges.map((m) => { const p = previews[m.drop.id]; return <li key={m.drop.id} title={`${m.keep.name} keeps ${m.drop.name}'s unique chunks`}>{pairLabels(m.keep.name, m.drop.name)[0]} kept; {pairLabels(m.keep.name, m.drop.name)[1]} removed: <strong>{p.chunks_moved}</strong> chunks moved, <strong>{p.chunks_dropped}</strong> dropped</li> })}
          </ul>
        </>
      )}
      {chunkTotal('remove') > 0 && <p><strong>{chunkTotal('remove')} duplicate {chunkTotal('remove') === 1 ? 'chunk' : 'chunks'}</strong> are exact copies: one copy stays, nothing is lost.</p>}
      {chunkTotal('merge') > 0 && <p><strong>{chunkTotal('merge')} close {chunkTotal('merge') === 1 ? 'copy' : 'copies'}</strong> are merged: the chunk indexed first keeps both texts, the other chunk is removed.</p>}
      <p className="dc-muted">The original files are kept. The work is queued and runs in the background, one record after another; a failure does not stop the rest.</p>
      {[...plan.warnings, ...plan.skipped.map((s) => `${s.name} is skipped: ${s.reason}.`), ...chunkOps.filter((o) => o.error).map((o) => `${o.pairs.length} chunk ${o.action === 'merge' ? 'merges' : 'removals'} cannot run: ${o.error}.`), ...unpreviewed.map((a) => `${shortPath(a.drop.name)} cannot be merged: ${previewErrors[a.drop.id] ?? 'no preview'}.`)].map((w) => <Callout key={w} tone="warn" compact role="note">{w}</Callout>)}
      {steps === 0 && <Callout tone="bad" compact role="alert">Nothing can run.</Callout>}
      {startError && <Callout tone="bad" compact role="alert">{startError}</Callout>}
    </ConfirmDialog>
  )
}
