import { useEffect, useMemo, useState } from 'react'
import { ActionLink, Checkbox, ScrollList } from '../../../../../design-system'
import type { ListColumn } from '../../../../../design-system'
import type { DupDoc } from './duplicate-rule'
import { buildApplyPlan, dupPercent, isFullDup, pairLabels, sortDupDocs } from './dup-list'
import type { DocRef } from './dup-list'

interface Props {
  dupDocs: DupDoc[]
  /** name and chunk count of a document (decides which side a merge keeps) */
  lookup: (id: string) => DocRef | undefined
  /** disables every action while something else runs; the reason shows on hover */
  busy?: boolean
  /** run each ticked row's suggested action (remove a 100% copy, merge a partial overlap) after one confirmation; resolves when the confirmation is ready */
  onApply: (rows: DupDoc[]) => Promise<void> | void
  /** merge this row's pair, the owner chooses which document stays */
  onMerge: (d: DupDoc) => void
}

/** Documents that duplicate another document, every row with a checkbox: 100% copies first (suggested: remove), partial overlaps after (suggested: merge). */
export function DuplicateList({ dupDocs, lookup, busy, onApply, onMerge }: Props) {
  const sorted = useMemo(() => sortDupDocs(dupDocs), [dupDocs])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [preparing, setPreparing] = useState(false)
  useEffect(() => { setSelected((s) => new Set([...s].filter((id) => sorted.some((d) => d.docId === id)))) }, [sorted]) // a removed document leaves the selection
  const allPicked = sorted.length > 0 && sorted.every((d) => selected.has(d.docId))
  const toggle = (id: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n })
  const chosen = sorted.filter((d) => selected.has(d.docId))
  const actionCount = useMemo(() => buildApplyPlan(chosen, lookup).actions.length, [chosen, lookup]) // both rows of a pair are ticked by Select all but run once
  const why = busy ? 'A run or another change is in progress.' : undefined

  async function apply() {
    setPreparing(true)
    try { await onApply(chosen) } finally { setPreparing(false) }
  }

  const columns: ListColumn<DupDoc>[] = [
    {
      key: 'pick', width: 130,
      header: <Checkbox label="Select all" checked={allPicked} indeterminate={selected.size > 0 && !allPicked} disabled={busy || preparing} onChange={(on) => setSelected(on ? new Set(sorted.map((d) => d.docId)) : new Set())} />,
      cell: (d) => <Checkbox label={`Select ${d.docName}`} hideLabel checked={selected.has(d.docId)} disabled={busy || preparing} onChange={(on) => toggle(d.docId, on)} />,
    },
    {
      key: 'pair', header: 'Documents',
      cell: (d) => { const [l, r] = pairLabels(d.docName, d.of); return <span title={`${d.docName} ≈ ${d.of}`}>{l} ≈ {r} · {dupPercent(d)}%</span> },
    },
  ]

  return (
    <div className="md-dups">
      <div className="md-dups__bar">
        <strong>Duplicate documents ({sorted.length})</strong>
        <button type="button" className="dc-btn dc-btn--sm dc-btn--primary" disabled={busy || preparing || actionCount === 0} title={why ?? (chosen.length > actionCount ? `${chosen.length} rows ticked; both rows of a pair run once.` : undefined)} onClick={() => void apply()}>{preparing ? 'Checking merges…' : `Apply suggested (${actionCount})`}</button>
      </div>
      <ScrollList label="Documents that duplicate another document" rows={sorted} rowKey={(d) => d.docId} columns={columns} height={220} page={10} resetKey={sorted.length}
        actions={(d) => (isFullDup(d)
          ? <ActionLink tone="bad" disabled={busy || preparing} title={why} aria-label={`Remove duplicate ${d.docName}`} onClick={() => void onApply([d])}>Remove duplicate</ActionLink>
          : <ActionLink disabled={busy || preparing} title={why} aria-label={`Merge ${d.docName} with ${d.of}`} onClick={() => onMerge(d)}>Merge</ActionLink>)} />
    </div>
  )
}
