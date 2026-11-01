import { useState } from 'react'
import { Callout, ConfirmDialog } from '../../../../design-system'
import { mergeDocuments, removeDocument } from '../../../../api/ingest-api'
import type { MergeCounts } from '../../../../api/ingest-api'
import { pairLabels, planTotals, shortPath } from './map/dup-list'
import type { ApplyPlan, DupAction } from './map/dup-list'

export interface ApplyReady {
  plan: ApplyPlan
  /** dry-run counts by dropped document id; a merge without an entry could not be previewed and is not run */
  previews: Record<string, MergeCounts>
  /** why a merge could not be previewed, by dropped document id */
  previewErrors: Record<string, string>
}

interface Result { label: string; ok: boolean; message: string }

interface Props extends ApplyReady {
  onClose: () => void
  /** the page is locked while the run goes on */
  onBusy: (busy: boolean) => void
  /** the run is over: reload the lists and the map */
  onFinished: () => void
}

const label = (a: DupAction) => (a.kind === 'remove' ? `Remove ${shortPath(a.drop.name)}` : (() => { const [d, k] = pairLabels(a.drop.name, a.keep.name); return `Merge ${d} into ${k}` })())

/** One confirmation for the ticked rows' suggested actions, then runs them one after another, with progress and a result per record. A failure never stops the rest. */
export function ApplyDialog({ plan, previews, previewErrors, onClose, onBusy, onFinished }: Props) {
  const [phase, setPhase] = useState<'confirm' | 'running' | 'done'>('confirm')
  const [results, setResults] = useState<Result[]>([])
  const runnable = plan.actions.filter((a) => a.kind === 'remove' || previews[a.drop.id])
  const unpreviewed = plan.actions.filter((a) => a.kind === 'merge' && !previews[a.drop.id])
  const totals = planTotals({ ...plan, actions: runnable })
  const merges = runnable.filter((a): a is Extract<DupAction, { kind: 'merge' }> => a.kind === 'merge')

  async function run() {
    setPhase('running')
    onBusy(true)
    for (const a of runnable) {
      let r: Result
      try {
        if (a.kind === 'remove') {
          await removeDocument(a.drop.id)
          r = { label: label(a), ok: true, message: 'removed' }
        } else {
          const m = await mergeDocuments(a.keep.id, a.drop.id, previews[a.drop.id])
          r = { label: label(a), ok: true, message: `${m.chunks_moved} chunks moved, ${m.chunks_dropped} dropped` }
        }
      } catch (e) {
        r = { label: label(a), ok: false, message: e instanceof Error ? e.message : 'failed' }
      }
      setResults((prev) => [...prev, r])
    }
    setPhase('done')
    onBusy(false)
    onFinished()
  }

  const failed = results.filter((r) => !r.ok).length
  return (
    <ConfirmDialog open title={phase === 'confirm' ? 'Apply the suggested actions?' : phase === 'running' ? `Working… ${results.length} of ${runnable.length}` : 'Finished'}
      danger confirmLabel={phase === 'confirm' ? 'Apply' : 'Close'} cancelLabel={phase === 'confirm' ? 'Cancel' : 'Close'}
      confirmDisabled={phase !== 'confirm' || runnable.length === 0}
      onCancel={() => { if (phase !== 'running') onClose() }} onConfirm={() => void run()}>
      {phase === 'confirm' && (
        <>
          {totals.removals > 0 && <p><strong>{totals.removals} {totals.removals === 1 ? 'removal' : 'removals'}</strong> ({totals.removalChunks} chunks). {totals.uniqueLost > 0 ? <><strong>{totals.uniqueLost} unique chunks</strong> are in no other document and will be lost.</> : 'No unique chunk is lost.'}</p>}
          {merges.length > 0 && (
            <>
              <p><strong>{merges.length} {merges.length === 1 ? 'merge' : 'merges'}</strong>: the document with more chunks is kept.</p>
              <ul className="md-apply__list">
                {merges.map((m) => { const p = previews[m.drop.id]; return <li key={m.drop.id} title={`${m.keep.name} keeps ${m.drop.name}'s unique chunks`}>{pairLabels(m.keep.name, m.drop.name)[0]} kept; {pairLabels(m.keep.name, m.drop.name)[1]} removed: <strong>{p.chunks_moved}</strong> chunks moved, <strong>{p.chunks_dropped}</strong> dropped</li> })}
              </ul>
            </>
          )}
          <p className="dc-muted">The original files are kept. Records run one after another; a failure does not stop the rest.</p>
          {[...plan.warnings, ...plan.skipped.map((s) => `${s.name} is skipped: ${s.reason}.`), ...unpreviewed.map((a) => `${shortPath(a.drop.name)} cannot be merged: ${previewErrors[a.drop.id] ?? 'no preview'}.`)].map((w) => <Callout key={w} tone="warn" compact role="note">{w}</Callout>)}
          {runnable.length === 0 && <Callout tone="bad" compact role="alert">Nothing can run.</Callout>}
        </>
      )}
      {phase !== 'confirm' && (
        <>
          <ul className="md-apply__list" aria-live="polite">
            {results.map((r) => <li key={r.label} className={r.ok ? undefined : 'md-apply__bad'}>{r.ok ? 'Done' : 'Failed'}: {r.label} ({r.message})</li>)}
          </ul>
          {phase === 'done' && <p>{results.length - failed} succeeded{failed ? `, ${failed} failed` : ''}.</p>}
        </>
      )}
    </ConfirmDialog>
  )
}
