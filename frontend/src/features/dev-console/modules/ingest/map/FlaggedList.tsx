import { useEffect, useMemo, useState } from 'react'
import { ActionLink, Checkbox, ConfirmDialog, ScrollList } from '../../../../../design-system'
import type { ListColumn } from '../../../../../design-system'
import type { ChunkFlag } from '../../../../../api/ingest-api'
import { shortPath } from './dup-list'
import { flagKey, ruleLabel, sortFlags } from './flagged-list'

export type FlagAction = 'release' | 'delete'

interface Props {
  flags: ReadonlyArray<ChunkFlag>
  selectedKey?: string | null
  /** a row was clicked: show its detail and mark its stand-in dot */
  onSelect: (f: ChunkFlag) => void
  /** disables every action while something else runs; the reason shows on hover */
  busy?: boolean
  /** run one action on these chunks, after the owner confirmed it */
  onAct?: (action: FlagAction, flags: ChunkFlag[]) => Promise<void> | void
}

const COPY: Record<FlagAction, { verb: string; title: (n: number) => string; text: string; danger: boolean }> = {
  release: { verb: 'Release', danger: false, title: (n) => `Release ${n} flagged chunk${n === 1 ? '' : 's'}?`, text: 'The chunk goes into the search index although the safety scan flagged it. Do this only after reading it.' },
  delete: { verb: 'Delete', danger: true, title: (n) => `Delete ${n} flagged chunk${n === 1 ? '' : 's'}?`, text: 'The chunk stays out of the index and its flag is cleared. The original file is not touched; indexing the file again flags the chunk again.' },
}

/** Chunks the safety scan flagged and held out of the index; each can be released into the index or deleted. */
export function FlaggedList({ flags, selectedKey, onSelect, busy, onAct }: Props) {
  const rows = useMemo(() => sortFlags(flags), [flags])
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [ask, setAsk] = useState<{ action: FlagAction; rows: ChunkFlag[] } | null>(null)
  const [working, setWorking] = useState(false)
  useEffect(() => { setPicked((s) => new Set([...s].filter((k) => rows.some((f) => flagKey(f) === k)))) }, [rows]) // a handled flag leaves the selection
  const allPicked = rows.length > 0 && rows.every((f) => picked.has(flagKey(f)))
  const toggle = (k: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(k); else n.delete(k); return n })
  const chosen = rows.filter((f) => picked.has(flagKey(f)))
  const off = busy || working || !onAct
  const why = busy ? 'A run or another change is in progress.' : undefined

  async function confirm() {
    const a = ask
    setAsk(null)
    if (!a || !onAct) return
    setWorking(true)
    try { await onAct(a.action, a.rows) } finally { setWorking(false) }
  }

  const columns: ListColumn<ChunkFlag>[] = [
    {
      key: 'pick', width: 130,
      header: <Checkbox label="Select all" checked={allPicked} indeterminate={picked.size > 0 && !allPicked} disabled={off} onChange={(on) => setPicked(on ? new Set(rows.map(flagKey)) : new Set())} />,
      cell: (f) => <Checkbox label={`Select flagged chunk ${f.chunk_index ?? ''} of ${f.file}`} hideLabel checked={picked.has(flagKey(f))} disabled={off} onChange={(on) => toggle(flagKey(f), on)} />,
    },
    { key: 'file', header: 'File', cell: (f) => <ActionLink aria-label={`Show flagged chunk ${f.chunk_index ?? ''} of ${f.file}`} aria-pressed={selectedKey === flagKey(f)} title={f.file} onClick={() => onSelect(f)}>{shortPath(f.file)}</ActionLink> },
    { key: 'chunk', header: 'Chunk', width: 70, cell: (f) => f.chunk_index ?? '–' },
    { key: 'rule', header: 'Rule', width: 150, cell: (f) => <span className="dc-tag dc-tag--warn">{ruleLabel(f.rule)}</span> },
    { key: 'excerpt', header: 'Excerpt', cell: (f) => <span className="md-excerpt" title={f.excerpt}>{f.excerpt ?? ''}</span> },
  ]
  return (
    <div className="md-dups" data-testid="flagged-panel">
      <div className="md-dups__bar">
        <strong>Flagged chunks ({rows.length})</strong>
        <span>
          <button type="button" className="dc-btn dc-btn--sm" disabled={off || chosen.length === 0} title={why} onClick={() => setAsk({ action: 'release', rows: chosen })}>Release selected ({chosen.length})</button>{' '}
          <button type="button" className="dc-btn dc-btn--sm dc-btn--danger" disabled={off || chosen.length === 0} title={why} onClick={() => setAsk({ action: 'delete', rows: chosen })}>Delete selected ({chosen.length})</button>
        </span>
      </div>
      <ScrollList label="Flagged chunks" rows={rows} rowKey={flagKey} columns={columns} height={220} page={10} resetKey={rows.length}
        actions={(f) => (
          <>
            <ActionLink disabled={off} title={why} aria-label={`Release flagged chunk ${f.chunk_index ?? ''} of ${f.file}`} onClick={() => setAsk({ action: 'release', rows: [f] })}>Release</ActionLink>
            <ActionLink tone="bad" disabled={off} title={why} aria-label={`Delete flagged chunk ${f.chunk_index ?? ''} of ${f.file}`} onClick={() => setAsk({ action: 'delete', rows: [f] })}>Delete</ActionLink>
          </>
        )} />
      <ConfirmDialog open={ask !== null} title={ask ? COPY[ask.action].title(ask.rows.length) : ''} confirmLabel={ask ? COPY[ask.action].verb : 'Confirm'} danger={ask ? COPY[ask.action].danger : false} onConfirm={() => void confirm()} onCancel={() => setAsk(null)}>
        {ask ? COPY[ask.action].text : null}
      </ConfirmDialog>
    </div>
  )
}
