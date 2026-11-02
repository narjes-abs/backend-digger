import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { VectorMap } from '../../../../../api/dev-real'
import type { ChunkFlag } from '../../../../../api/ingest-api'
import { formatDateTime } from '../../../../../api/dev-logic'
import { formatRatio } from '../../../../../api/format'
import { Callout, DetailPanel, NO_FILTER, ScatterFilterPanel, ScatterMap } from '../../../../../design-system'
import type { ScatterFilter, ScatterOptions } from '../../../../../design-system'
import type { DupDoc } from './duplicate-rule'
import { DuplicateList } from './DuplicateList'
import { chunkDups } from './chunk-dups'
import type { ChunkDup } from './chunk-dups'
import type { DocRef } from './dup-list'
import { liveStatus } from './map-live'
import { filterMap, filterStatus } from './map-filter'
import type { TimeRange } from './map-filter'
import { FLAG_DOT, duplicateChunkIds, flagsByChunk, toScatter } from './to-scatter'
import { FlaggedList } from './FlaggedList'
import type { FlagAction } from './FlaggedList'
import { flagKey, flaggedPanelOpen, ruleLabel } from './flagged-list'
import { shortPath } from './dup-list'
import './map-diagram.css'

const OPTIONS: ScatterOptions = { scaleDots: true, colourByGroup: true, legend: true, zoomControls: true, labels: true }
const NONE: ReadonlySet<string> = new Set()
const NO_DOC = (): undefined => undefined
const NO_FLAGS: ReadonlyArray<ChunkFlag> = []

interface Props {
  map: VectorMap
  /** documents that are near-copies of another one (see duplicate-rule.ts); "Remove duplicate" is offered only for these */
  dupDocs?: DupDoc[]
  onRemoveDuplicate?: (d: DupDoc) => void
  /** the extra chunk copies of the duplicate list; the page passes the ones it counts in its overview tile so both read the same rows (without it they are worked out from `map` and `dupDocs`) */
  chunkRows?: ChunkDup[]
  /** name and chunk count of a document, for the duplicate list */
  docRef?: (id: string) => DocRef | undefined
  /** run the suggested action of each ticked duplicate row (the list's "Apply suggested" and row remove links) */
  onApply?: (docs: DupDoc[], chunks: ChunkDup[]) => Promise<void> | void
  /** merge one partly overlapping pair */
  onMerge?: (d: DupDoc) => void
  /** disables the remove buttons while something else runs */
  busy?: boolean
  /** the hover reason of the duplicate list when `busy` */
  busyReason?: string
  /** what the duplicates job has already removed: those rows leave the list at once (see DuplicateList) */
  removedDocIds?: ReadonlySet<string>
  removedChunkIds?: ReadonlySet<string>
  /** the duplicates job's progress box, shown inside the duplicate list's box */
  progress?: ReactNode
  /** chunk id from `?focus=`: selects that dot and zooms to it */
  focus?: string | null
  /** called when the user selects something, so the page can clear `?focus=` */
  onSelectUser?: () => void
  /** a run is going: the status line says "Ingesting" */
  running?: boolean
  /** chunk ids added since the last map; they are ringed (pulsing) until the page clears them */
  freshIds?: ReadonlySet<string>
  /** chunks added since the run began */
  newCount?: number
  /** the page-level time range (last indexed); chunks outside it are left out */
  range?: TimeRange
  /** file names (sources) whose document failed: their chunks get the status "failed" */
  failedSources?: ReadonlySet<string>
  /** chunks the safety scan flagged (file, chunk_index, rule, excerpt): only those chunks get the status "flagged" */
  flags?: ReadonlyArray<ChunkFlag>
  /** release or delete flagged chunks (already confirmed in the list) */
  onFlagAct?: (action: FlagAction, flags: ChunkFlag[]) => Promise<void> | void
  /** a folder chip's remove button was clicked (`top-level files` too); without it the chips have no remove button */
  onRemoveSource?: (folder: string) => void
  /** switches every chip's remove button off; the text is the reason, shown as its title */
  removeSourceDisabled?: string
}

/** The sentence that ties the pink dots to the list: every chunk with a near-copy elsewhere is either an extra copy (a list row) or a copy that stays. */
function withCopy(n: number, extras: number, hasDocs: boolean): string {
  const head = `${n.toLocaleString('en')} chunk${n === 1 ? '' : 's'} ${n === 1 ? 'has' : 'have'} a near-copy in another document.`
  if (extras === 0) return head
  const stay = Math.max(0, n - extras)
  return `${head} ${extras.toLocaleString('en')} ${extras === 1 ? 'is an extra copy' : 'are extra copies'} to clean up (listed below); the other ${stay.toLocaleString('en')} ${hasDocs ? 'stay or belong to a duplicate document' : 'stay as the kept copy'}.`
}

/** The chunk map of the Data sources page: filter panel (type, folder, status), the canvas map, status line, duplicate documents and a detail panel. */
export function MapDiagram({ map: fullMap, dupDocs = [], chunkRows: chunkRowsProp, onRemoveDuplicate, docRef = NO_DOC, onApply, onMerge, busy, busyReason, removedDocIds, removedChunkIds, progress, focus, onSelectUser, running = false, freshIds, newCount = 0, range = 'all', failedSources = NONE, flags = NO_FLAGS, onFlagAct, onRemoveSource, removeSourceDisabled }: Props) {
  const [filter, setFilter] = useState<ScatterFilter>(NO_FILTER)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [focusReq, setFocusReq] = useState<{ id: string; seq: number } | null>(null)
  // the time filter removes chunks before anything is drawn or counted
  const map = useMemo(() => filterMap(fullMap, range, Date.now()), [fullMap, range])
  const model = useMemo(() => toScatter({ map, failedSources, flags }), [map, failedSources, flags])
  const ownChunkRows = useMemo(() => chunkDups(map, dupDocs), [map, dupDocs])
  const chunkRows = chunkRowsProp ?? ownChunkRows
  const flagsOf = useMemo(() => flagsByChunk(map.points, flags), [map, flags])
  const flagged = flags.length
  const [selFlag, setSelFlag] = useState<ChunkFlag | null>(null)
  const showFlagged = flagged > 0 && flaggedPanelOpen(filter.statuses)
  useEffect(() => { if (selFlag && !flags.some((f) => flagKey(f) === flagKey(selFlag))) setSelFlag(null) }, [flags, selFlag]) // the flag is gone (re-indexed or removed)
  const total = map.points.length
  const sampled = model.shown < model.total

  const pointById = useMemo(() => new Map(map.points.map((p) => [p.id, p])), [map])
  const shownIds = useMemo(() => new Set(model.points.map((p) => p.id)), [model])
  const scatterById = useMemo(() => new Map(model.points.map((p) => [p.id, p])), [model])
  useEffect(() => { if (selectedId && !pointById.has(selectedId)) setSelectedId(null) }, [selectedId, pointById]) // filtered out: deselect

  const cardRef = useRef<HTMLElement>(null)
  const scrolledFor = useRef<string | null>(null)
  const seq = useRef(0)
  useEffect(() => {
    if (!focus || !shownIds.has(focus)) return
    if (scrolledFor.current === focus) return // a live refetch must not re-select, re-zoom or re-scroll
    scrolledFor.current = focus
    setSelectedId(focus)
    seq.current += 1
    setFocusReq({ id: focus, seq: seq.current })
    cardRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus, shownIds])

  const selectFlag = (f: ChunkFlag) => { onSelectUser?.(); setSelectedId(null); setSelFlag(f) }
  const select = (id: string | null) => {
    const flag = id?.startsWith(FLAG_DOT) ? flags.find((f) => FLAG_DOT + flagKey(f) === id) : undefined // a stand-in dot opens its flag
    if (flag) { selectFlag(flag); return }
    onSelectUser?.(); setSelFlag(null); setSelectedId(id)
  }
  const status = range === 'all' ? liveStatus(running, newCount, total) : `${running ? `${liveStatus(running, newCount, total)}. ` : ''}${filterStatus(total, fullMap.points.length, range)}`
  const sel = selectedId ? pointById.get(selectedId) : undefined
  const selScatter = selectedId ? scatterById.get(selectedId) : undefined
  const folder = selScatter ? model.groups.find((g) => g.id === selScatter.group)?.label ?? selScatter.group : ''
  const selDup = sel?.source ? dupDocs.find((d) => d.docName === sel.source) : undefined
  const removeButton = (d: DupDoc) => (
    <button type="button" className="dc-btn dc-btn--sm dc-btn--danger" disabled={busy || !onRemoveDuplicate} aria-label={`Remove duplicate ${d.docName}`} onClick={() => onRemoveDuplicate?.(d)}>Remove duplicate</button>
  )
  const duplicates = model.points.filter((p) => p.status === 'duplicate').length
  const withCopyCount = useMemo(() => duplicateChunkIds(map).size, [map])

  return (
    <section ref={cardRef} className="dc-card" aria-label="Data map" data-assist-id="ingest-map">
      <p className="md-caption">One dot per chunk, coloured by folder. Hollow red = failed document, amber = flagged by the safety scan (held out of the index; the dot sits beside a neighbour chunk of the same file and the chunk is listed under the flagged chip), pink = 97% or more match with a chunk of another document. Filter on the left, click a dot for details.</p>
      <p className={`md-live${running ? ' md-live--on' : ''}`} role="status" data-testid="map-live-status">{status}</p>
      {sampled && <Callout compact role="note">Showing {model.shown.toLocaleString('en')} of {model.total.toLocaleString('en')} chunks: every duplicate, flagged and failed chunk, plus a fair share of each document.</Callout>}
      {flagged > 0 && <p className="md-caption" role="note">{flagged} flagged chunk{flagged === 1 ? ' is' : 's are'} held out of the index, see the flagged list.</p>}
      <div className="ds-scatter-split md-split">
        <ScatterFilterPanel points={model.points} groups={model.groups} types={model.types} statuses={model.statuses} filter={filter} onChange={setFilter} groupColour={(g) => g.colour ?? ''} />
        <div className="md-main">
          <ScatterMap points={model.points} groups={model.groups} types={model.types} statuses={model.statuses} options={OPTIONS} label="Chunk map"
            filter={filter} onFilterChange={setFilter} selectedId={selFlag ? FLAG_DOT + flagKey(selFlag) : selectedId} onSelect={select} freshIds={freshIds} focus={focusReq} onRemoveGroup={onRemoveSource && ((id) => onRemoveSource(id))} removeGroupDisabled={removeSourceDisabled} />
          {(sel || selFlag) && <DetailPanel title={selFlag ? `${shortPath(selFlag.file)} · chunk ${selFlag.chunk_index ?? '–'}` : sel ? sel.id : 'Chunk detail'} kind={selFlag ? 'flagged chunk' : sel ? 'chunk' : undefined} onClose={sel || selFlag ? () => select(null) : undefined} closeLabel="Clear focus" aria-label="Chunk detail">
            {selFlag ? (
              <>
                <div className="md-badges"><span className="dc-tag" title={selFlag.file}>{selFlag.file}</span><span className="dc-tag dc-tag--warn">{ruleLabel(selFlag.rule)}</span></div>
                <dl className="md-facts"><dt>Chunk</dt><dd>{selFlag.chunk_index ?? 'unknown'}</dd><dt>Rule</dt><dd>{ruleLabel(selFlag.rule)}</dd></dl>
                {selFlag.excerpt && <p className="md-snippet" data-testid="flag-excerpt">{selFlag.excerpt}</p>}
                <p className="md-snippet">Held out of the index by the safety scan. Its amber dot is a stand-in beside a neighbour chunk of the same file.</p>
              </>
            ) : !sel || !selScatter ? <p className="dc-muted">Click a dot to see its document, folder, type and status.</p> : (
              <>
                <div className="md-badges">
                  <span className="dc-tag">{sel.source ?? 'no document'}</span>
                  <span className={`dc-tag${selScatter.status === 'failed' ? ' dc-tag--bad' : selScatter.status ? ' dc-tag--warn' : ' dc-tag--ok'}`}>{selScatter.status ?? 'indexed'}</span>
                </div>
                <dl className="md-facts">
                  <dt>Folder</dt><dd>{folder}</dd>
                  <dt>Type</dt><dd>{selScatter.type ?? 'other'}</dd>
                  <dt>Indexed</dt><dd>{sel.indexed_at ? formatDateTime(sel.indexed_at) : 'unknown'}</dd>
                  {sel.team && <><dt>Team</dt><dd>{sel.team}</dd></>}
                </dl>
                {(flagsOf.get(sel.id) ?? []).map((f, i) => (
                  <p key={i} className="md-snippet" data-testid="chunk-flag"><strong>Flagged: {f.rule}</strong>{f.excerpt ? ` · ${f.excerpt}` : ''}</p>
                ))}
                {sel.snippet && <p className="md-snippet">{sel.snippet}</p>}
                {selDup && (
                  <>
                    <p className="md-snippet">{selDup.docName} is {formatRatio(selDup.dupShare)} near-identical to {selDup.of}.</p>
                    {removeButton(selDup)}
                  </>
                )}
              </>
            )}
          </DetailPanel>}
        </div>
      </div>
      {showFlagged && <FlaggedList flags={flags} selectedKey={selFlag ? flagKey(selFlag) : null} onSelect={selectFlag} busy={busy} onAct={onFlagAct} />}
      <div className="md-suggest">
        <Callout tone={duplicates ? 'warn' : 'info'} compact role="status">
          {duplicates ? withCopy(withCopyCount, chunkRows.length, dupDocs.length > 0) : 'No near-duplicates across documents.'}
        </Callout>
        {(dupDocs.length > 0 || chunkRows.length > 0 || progress) && <DuplicateList dupDocs={dupDocs} chunkDups={chunkRows} lookup={docRef} busy={busy} busyReason={busyReason} removedDocIds={removedDocIds} removedChunkIds={removedChunkIds} progress={progress} onApply={(docs, chunks) => onApply?.(docs, chunks)} onMerge={(d) => onMerge?.(d)} />}
      </div>
    </section>
  )
}
