import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ActionLink, Checkbox, ScrollList, Segmented } from '../../../../../design-system'
import type { ListColumn } from '../../../../../design-system'
import type { DupDoc } from './duplicate-rule'
import { chunkLabel, chunkPercent, chunkPlan, chunkPlanSize, isExactChunk } from './chunk-dups'
import type { ChunkDup } from './chunk-dups'
import { visibleDuplicates } from './duplicate-rows'
import { buildApplyPlan, dupPercent, isFullDup, pairLabels, sortDupDocs } from './dup-list'
import type { DocRef } from './dup-list'

const NO_CHUNKS: ChunkDup[] = []
const NO_IDS: ReadonlySet<string> = new Set()

type Show = 'all' | 'documents' | 'chunks'
/** A list row: a whole duplicate document or one extra chunk copy, with one selection key. */
type Row = { kind: 'doc'; key: string; doc: DupDoc } | { kind: 'chunk'; key: string; chunk: ChunkDup }

/** Lowest cosine (as a percent) the backend offers a close copy at: the merge threshold. */
const CLOSE_FROM = 97
const percentOf = (r: Row): number => (r.kind === 'doc' ? dupPercent(r.doc) : chunkPercent(r.chunk))
const sharpness = (r: Row): number => (r.kind === 'doc' ? r.doc.dupShare : r.chunk.cosine)

interface Props {
  dupDocs: DupDoc[]
  /** extra chunk copies (one row per chunk to remove or merge) outside whole-document duplicates (see chunk-dups.ts) */
  chunkDups?: ChunkDup[]
  /** name and chunk count of a document (decides which side a merge keeps) */
  lookup: (id: string) => DocRef | undefined
  /** disables every action while something else runs; the reason shows on hover */
  busy?: boolean
  /** the hover reason when `busy` (default: a run or another change is in progress) */
  busyReason?: string
  /** documents the duplicates job has already removed: a row naming one of them on either side is gone */
  removedDocIds?: ReadonlySet<string>
  /** chunks the duplicates job has already deleted: a row naming one of them on either side is gone */
  removedChunkIds?: ReadonlySet<string>
  /** the job's progress box, shown above the list (also when the list is empty) */
  progress?: ReactNode
  /** run each ticked row's suggested action (remove an exact copy, merge a close one) after one confirmation; resolves when the confirmation is ready */
  onApply: (docs: DupDoc[], chunks: ChunkDup[]) => Promise<void> | void
  /** merge this document pair, the owner chooses which document stays */
  onMerge: (d: DupDoc) => void
}

/** Everything that duplicates something else, documents and chunks in one list, every row with a checkbox: exact copies first (suggested: remove one), close copies after (suggested: merge). */
export function DuplicateList({ dupDocs: allDocs, chunkDups: allChunks = NO_CHUNKS, lookup, busy, busyReason, removedDocIds = NO_IDS, removedChunkIds = NO_IDS, progress, onApply, onMerge }: Props) {
  const [show, setShow] = useState<Show>('all')
  const { docs: dupDocs, chunks: chunkDups } = useMemo(() => visibleDuplicates(allDocs, allChunks, removedDocIds, removedChunkIds), [allDocs, allChunks, removedDocIds, removedChunkIds])
  const rows = useMemo<Row[]>(() => [
    ...(show === 'chunks' ? [] : sortDupDocs(dupDocs).map((doc): Row => ({ kind: 'doc', key: `d:${doc.docId}`, doc }))),
    ...(show === 'documents' ? [] : chunkDups.map((chunk): Row => ({ kind: 'chunk', key: `c:${chunk.key}`, chunk }))),
  ].sort((a, b) => percentOf(b) - percentOf(a) || sharpness(b) - sharpness(a)), [dupDocs, chunkDups, show])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [preparing, setPreparing] = useState(false)
  useEffect(() => { // a removed row leaves the selection; the same set is kept when nothing left, so this never re-renders in a loop
    setSelected((s) => { const kept = [...s].filter((k) => rows.some((r) => r.key === k)); return kept.length === s.size ? s : new Set(kept) })
  }, [rows])
  const allPicked = rows.length > 0 && rows.every((r) => selected.has(r.key))
  const toggle = (key: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n })
  const chosen = rows.filter((r) => selected.has(r.key))
  const chosenDocs = useMemo(() => chosen.flatMap((r) => (r.kind === 'doc' ? [r.doc] : [])), [chosen])
  const chosenChunks = useMemo(() => chosen.flatMap((r) => (r.kind === 'chunk' ? [r.chunk] : [])), [chosen])
  const actionCount = useMemo( // both rows of a document pair are ticked by Select all but run once; a chunk taken by an earlier pair is left out
    () => buildApplyPlan(chosenDocs, lookup).actions.length + chunkPlanSize(chunkPlan(chosenChunks)),
    [chosenDocs, chosenChunks, lookup])
  const why = busy ? busyReason ?? 'A run or another change is in progress.' : undefined
  const counts = { documents: dupDocs.length, chunks: chunkDups.length }
  const shownCount = rows.length // the heading, the switch and the visible rows are always the same number
  const exactCount = rows.filter((r) => percentOf(r) === 100).length // rows that are an identical copy; the others are close copies, so the two numbers add up to the rows
  const closeCount = shownCount - exactCount
  const closeFrom = Math.min(CLOSE_FROM, ...rows.map(percentOf)) // 97 unless a whole-document row is lower (its share of copied chunks can be 80 to 96)
  const headline = `${exactCount.toLocaleString('en')} = 100%${closeCount ? `, ${closeCount.toLocaleString('en')} = ${closeFrom}–99%` : ''}` // a zero close part is left out

  async function apply(docs: DupDoc[], chunks: ChunkDup[]) {
    setPreparing(true)
    try { await onApply(docs, chunks) } finally { setPreparing(false) }
  }

  const columns: ListColumn<Row>[] = [
    {
      key: 'pick', width: 130,
      header: <Checkbox label="Select all" checked={allPicked} indeterminate={selected.size > 0 && !allPicked} disabled={busy || preparing} onChange={(on) => setSelected(on ? new Set(rows.map((r) => r.key)) : new Set())} />,
      cell: (r) => <Checkbox label={`Select ${r.kind === 'doc' ? r.doc.docName : chunkLabel(r.chunk)}`} hideLabel checked={selected.has(r.key)} disabled={busy || preparing} onChange={(on) => toggle(r.key, on)} />,
    },
    {
      key: 'pair', header: 'Duplicates',
      cell: (r) => {
        if (r.kind === 'chunk') return <span title={`${r.chunk.keepName} #${r.chunk.keepIndex ?? '?'} ≈ ${r.chunk.dropName} #${r.chunk.dropIndex ?? '?'}`}><span className="dc-tag">chunk</span> {chunkLabel(r.chunk)} · {chunkPercent(r.chunk)}%</span>
        const [l, rt] = pairLabels(r.doc.docName, r.doc.of)
        return <span title={`${r.doc.docName} ≈ ${r.doc.of}`}><span className="dc-tag">document</span> {l} ≈ {rt} · {dupPercent(r.doc)}%</span>
      },
    },
  ]

  return (
    <div className="md-dups">
      <div className="md-dups__bar">
        <strong>Duplicates ({headline})</strong>
        <Segmented label="Show" value={show} onChange={setShow}
          options={[{ value: 'documents', label: `Docs (${counts.documents})` }, { value: 'chunks', label: `Chunks (${counts.chunks})` }, { value: 'all', label: `All (${counts.documents + counts.chunks})` }]} />
        <button type="button" className="dc-btn dc-btn--sm dc-btn--primary" disabled={busy || preparing || actionCount === 0} title={why ?? (chosen.length > actionCount ? `${chosen.length} rows ticked; some run together or are covered by another row.` : undefined)} onClick={() => void apply(chosenDocs, chosenChunks)}>{preparing ? 'Checking…' : `Apply suggested (${actionCount})`}</button>
      </div>
      <p className="dc-muted md-dups__note">Each row is one thing to clean up: a whole duplicate document, or one extra copy of a chunk. The copy indexed first stays; an exact copy is removed, a close one is merged into it. Apply suggested runs the ticked rows. A merge changes the kept chunk, so a few more rows can show up afterwards.</p>
      {progress}
      {rows.length > 0 && <ScrollList label="Documents and chunks that duplicate another" rows={rows} rowKey={(r) => r.key} columns={columns} height={220} page={10} resetKey={`${show}:${rows.length}`}
        actions={(r) => {
          if (r.kind === 'chunk') {
            return isExactChunk(r.chunk)
              ? <ActionLink tone="bad" disabled={busy || preparing} title={why} aria-label={`Remove duplicate chunk ${chunkLabel(r.chunk)}`} onClick={() => void apply([], [r.chunk])}>Remove duplicate</ActionLink>
              : <ActionLink disabled={busy || preparing} title={why} aria-label={`Merge chunk ${chunkLabel(r.chunk)}`} onClick={() => void apply([], [r.chunk])}>Merge</ActionLink>
          }
          const d = r.doc
          return isFullDup(d)
            ? <ActionLink tone="bad" disabled={busy || preparing} title={why} aria-label={`Remove duplicate ${d.docName}`} onClick={() => void apply([d], [])}>Remove duplicate</ActionLink>
            : <ActionLink disabled={busy || preparing} title={why} aria-label={`Merge ${d.docName} with ${d.of}`} onClick={() => onMerge(d)}>Merge</ActionLink>
        }} />}
    </div>
  )
}
