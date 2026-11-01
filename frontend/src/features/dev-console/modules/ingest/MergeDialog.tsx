import { useEffect, useState } from 'react'
import { Callout, ConfirmDialog, Segmented } from '../../../../design-system'
import { mergeDocuments, previewMerge } from '../../../../api/ingest-api'
import type { MergeCounts } from '../../../../api/ingest-api'
import type { LiveDocument } from '../../../../api/ingest-types'
import { pairLabels } from './map/dup-list'

interface Props {
  a: LiveDocument
  b: LiveDocument
  onClose: () => void
  /** the merge went through; the page reloads its lists */
  onDone: (message: string) => void
}

/** Merge two documents that overlap: the owner picks the one to keep (default: more chunks), sees what moves and what is dropped, then confirms. */
export function MergeDialog({ a, b, onClose, onDone }: Props) {
  const [keepId, setKeepId] = useState(a.chunks > b.chunks ? a.id : b.id)
  const [preview, setPreview] = useState<MergeCounts>()
  const [error, setError] = useState<string>()
  const [working, setWorking] = useState(false)
  const keep = keepId === a.id ? a : b
  const drop = keepId === a.id ? b : a
  const [labelA, labelB] = pairLabels(a.name, b.name) // same file name in two folders: the folder tells them apart
  const label = (d: LiveDocument) => (d.id === a.id ? labelA : labelB)

  useEffect(() => {
    let live = true
    setPreview(undefined)
    setError(undefined)
    previewMerge(keep.id, drop.id).then((p) => { if (live) setPreview(p) }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Could not preview the merge.') })
    return () => { live = false }
  }, [keep.id, drop.id])

  async function confirm() {
    if (!preview) return
    setWorking(true)
    try {
      await mergeDocuments(keep.id, drop.id, preview)
      onDone(`Merged ${drop.name} into ${keep.name}: ${preview.chunks_moved} chunks moved, ${preview.chunks_dropped} duplicates dropped. The original files are kept.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The merge failed.')
      setWorking(false)
    }
  }

  return (
    <ConfirmDialog open title="Merge two documents" confirmLabel={working ? 'Merging…' : 'Merge'} danger confirmDisabled={!preview || working} onCancel={onClose} onConfirm={() => void confirm()}>
      <p>Which document should stay?</p>
      <Segmented label="Document to keep" value={keepId} onChange={setKeepId} options={[a, b].map((d) => ({ value: d.id, label: `${label(d)} (${d.chunks} chunks)` }))} />
      {!preview && !error && <p className="dc-muted" role="status">Checking what would change…</p>}
      {preview && (
        <ul className="ingest-merge" role="status">
          <li><strong>Stays:</strong> <span title={keep.name}>{label(keep)}</span>, from {preview.keep.chunks_before} to <strong>{preview.keep.chunks_after}</strong> chunks</li>
          <li><strong>Dropped:</strong> {preview.chunks_dropped} of {preview.drop.chunks} chunks (copies of chunks it already has)</li>
          <li><strong>Moved:</strong> {preview.chunks_moved} unique chunks</li>
          <li><strong>Removed from search:</strong> <span title={drop.name}>{label(drop)}</span></li>
          <li className="dc-muted">Original files are kept; indexing the removed file again brings it back.</li>
        </ul>
      )}
      {error && <Callout tone="bad" compact role="alert">{error}</Callout>}
    </ConfirmDialog>
  )
}
