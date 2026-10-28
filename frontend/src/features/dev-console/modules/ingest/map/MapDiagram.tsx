import { useEffect, useMemo, useRef, useState } from 'react'
import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import { formatDateTime } from '../../../../../api/dev-logic'
import { formatRatio, formatScore } from '../../../../../api/format'
import { Callout, DetailPanel, Legend, NodeChip, Segmented, toneVar, useElementWidth } from '../../../../../design-system'
import type { KeyItem } from '../../../../../design-system'
import type { DupDoc } from './duplicate-rule'
import { liveStatus } from './map-live'
import { filterMap, filterStatus } from './map-filter'
import type { TimeRange } from './map-filter'
import { allLinks, degreeMap, isDuplicate, linkStyle, linksFor, nodeRadius, otherEnd, visibleLinks } from './map-links'
import type { ConnectionsMode } from './map-links'
import { STALE_DAYS } from '../ingest-logic'
import { baseXY, duplicateIds, groupPoints, isStale, pointLabel } from './vectors-logic'
import './map-diagram.css'

export type Lens = 'source' | 'health'
const LENSES = [
  { value: 'source', label: 'Document' },
  { value: 'health', label: 'Health' },
] as const
const CONNECTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'selected', label: 'Selected' },
  { value: 'all', label: 'All' },
] as const
const PAD = 28
const R = 5
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'unknown date')

interface Props {
  map: VectorMap
  /** documents that are near-copies of another one (see duplicate-rule.ts); "Remove duplicate" is offered only for these */
  dupDocs?: DupDoc[]
  onRemoveDuplicate?: (d: DupDoc) => void
  /** disables the remove buttons while something else runs */
  busy?: boolean
  /** chunk id from `?focus=`: selects that dot */
  focus?: string | null
  /** called when the user selects something, so the page can clear `?focus=` */
  onSelectUser?: () => void
  /** a run is going: the status line says "Ingesting" */
  running?: boolean
  /** chunk ids added since the last map; they are ringed until the page clears them */
  freshIds?: ReadonlySet<string>
  /** chunks added since the run began */
  newCount?: number
  /** the page-level time range (last indexed); chunks outside it, and their links, are left out */
  range?: TimeRange
}

/** The chunk map of the Data sources page: dots, two lenses (Document, Health), key, caption, suggestion and a detail panel. */
export function MapDiagram({ map: fullMap, dupDocs = [], onRemoveDuplicate, busy, focus, onSelectUser, running = false, freshIds, newCount = 0, range = 'all' }: Props) {
  const [lens, setLens] = useState<Lens>('source')
  const [selected, setSelected] = useState<string | null>(null)
  const [conn, setConn] = useState<ConnectionsMode>('off')
  const [boxRef, width] = useElementWidth<HTMLDivElement>(640)
  const height = width < 520 ? 320 : 440
  const now = useMemo(() => Date.now(), [])
  // the time filter removes chunks (and their links) before anything is drawn or counted
  const map = useMemo(() => filterMap(fullMap, range, Date.now()), [fullMap, range])
  const box = useMemo(() => ({ w: width, h: height, pad: PAD }), [width, height])

  const byId = useMemo(() => new Map(map.points.map((p) => [p.id, p])), [map])
  const dups = useMemo(() => duplicateIds(map), [map])
  const { groups, toneOf: sourceTone } = useMemo(() => groupPoints(map.points, 'source'), [map])
  const partners = useMemo(() => {
    const m = new Map<string, Array<{ id: string; cosine: number }>>()
    for (const d of map.duplicates) {
      m.set(d.a, [...(m.get(d.a) ?? []), { id: d.b, cosine: d.cosine }])
      m.set(d.b, [...(m.get(d.b) ?? []), { id: d.a, cosine: d.cosine }])
    }
    return m
  }, [map])

  useEffect(() => { if (selected && !byId.has(selected)) setSelected(null) }, [selected, byId]) // filtered out: deselect
  const links = useMemo(() => allLinks(map), [map])
  const degree = useMemo(() => degreeMap(links), [links])

  const cardRef = useRef<HTMLElement>(null)
  const scrolledFor = useRef<string | null>(null)
  useEffect(() => {
    if (!focus || !byId.has(focus)) return
    if (scrolledFor.current === focus) return // a live refetch must not re-select or re-scroll
    scrolledFor.current = focus
    setSelected(focus)
    cardRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus, byId])
  const total = map.points.length

  const staleIds = useMemo(() => new Set(map.points.filter((p) => isStale(p.indexed_at, now)).map((p) => p.id)), [map, now])
  const healthOf = (id: string): 'ok' | 'dup' | 'stale' => (dups.has(id) ? 'dup' : staleIds.has(id) ? 'stale' : 'ok')
  const colour = (id: string): string => {
    if (lens === 'health') { const h = healthOf(id); return h === 'ok' ? 'var(--ok)' : h === 'dup' ? 'var(--warn)' : 'var(--text-faint)' }
    return toneVar(sourceTone.get(id) ?? 'muted')
  }

  const status = range === 'all' ? liveStatus(running, newCount, total) : `${running ? `${liveStatus(running, newCount, total)}. ` : ''}${filterStatus(total, fullMap.points.length, range)}`
  const sel = selected ? byId.get(selected) : undefined
  const connected = useMemo(() => linksFor(links, sel?.id ?? null).map((l) => ({ id: otherEnd(l, sel!.id), cosine: l.cosine })), [links, sel])
  const focusSet = useMemo(() => new Set(sel ? [sel.id, ...(conn === 'off' ? partners.get(sel.id) ?? [] : connected).map((x) => x.id)] : []), [sel, partners, connected, conn])
  const drawn = useMemo(() => {
    if (conn !== 'off') return visibleLinks(links, conn, selected)
    if (selected) return linksFor(map.duplicates, selected)
    return lens === 'health' ? map.duplicates : []
  }, [conn, links, selected, map, lens])
  const radius = (id: string) => (conn === 'off' ? R : nodeRadius(R, degree.get(id) ?? 0))

  // captions and suggestions
  const pairs = map.duplicates.length
  const pairSources = useMemo(() => {
    const c = new Map<string, number>()
    for (const d of map.duplicates) {
      const k = [byId.get(d.a)?.source ?? '(none)', byId.get(d.b)?.source ?? '(none)'].sort().join(' and ')
      c.set(k, (c.get(k) ?? 0) + 1)
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]
  }, [map, byId])
  const caption: Record<Lens, string> = {
    source: `${groups.length} document${groups.length === 1 ? '' : 's'}, one colour each; the biggest first.`,
    health: `Green is fine, yellow is a near-duplicate, grey is stale (older than ${STALE_DAYS} days).`,
  }
  const suggestion: Record<Lens, string> = {
    source: groups.length > 1 ? `${groups[0].label} holds ${groups[0].count} of ${total} chunks (${Math.round((groups[0].count / Math.max(1, total)) * 100)}%).` : 'Only one document so far.',
    health: pairs ? `${pairs} near-duplicate pair${pairs === 1 ? '' : 's'}${pairSources ? `, mostly between ${pairSources[0]}` : ''}; ${staleIds.size} stale chunk${staleIds.size === 1 ? '' : 's'}.` : `No near-duplicates; ${staleIds.size} stale chunk${staleIds.size === 1 ? '' : 's'}.`,
  }
  const legend: KeyItem[] = lens === 'health'
    ? [{ label: 'ok', tone: 'ok' }, { label: 'near-duplicate', tone: 'warn' }, { label: 'stale', swatch: 'faint' }]
    : groups.map((g) => ({ label: g.label, tone: g.tone, count: g.count }))

  const at = (p: VectorPoint) => baseXY(p.x, p.y, box)
  const dim = (id: string) => (sel ? !focusSet.has(id) : false)
  const select = (id: string | null) => { onSelectUser?.(); setSelected((cur) => (id === null || cur === id ? null : id)) }
  const stale = sel ? staleIds.has(sel.id) : false
  const neighbours = sel ? partners.get(sel.id) ?? [] : []
  const selDup = sel?.source ? dupDocs.find((d) => d.docName === sel.source) : undefined
  const removeButton = (d: DupDoc) => (
    <button type="button" className="dc-btn dc-btn--sm dc-btn--danger" disabled={busy || !onRemoveDuplicate} aria-label={`Remove duplicate ${d.docName}`} onClick={() => onRemoveDuplicate?.(d)}>Remove duplicate</button>
  )

  return (
    <div className="md-grid">
      <section ref={cardRef} className="dc-card" aria-label="Data map" data-assist-id="ingest-map">
        <div className="md-head">
          <div className="md-controls">
            <span className="md-ctl"><span className="md-ctl__name">Lens</span><Segmented label="Lens" data-assist-id="ingest-map-lens" options={[...LENSES]} value={lens} onChange={setLens} /></span>
            <span className="md-ctl"><span className="md-ctl__name">Connections</span><Segmented label="Connections" data-assist-id="ingest-map-connections" options={[...CONNECTIONS]} value={conn} onChange={setConn} /></span>
          </div>
          {sel && <button type="button" className="dc-btn dc-btn--sm" onClick={() => select(null)}>Clear focus</button>}
        </div>
        <p className="md-caption">{caption[lens]}</p>
        <p className={`md-live${running ? ' md-live--on' : ''}`} role="status" data-testid="map-live-status">{status}</p>
        <div className="chart" ref={boxRef}>
          <svg className="md-svg" width={width} height={height} role="group" aria-label={`Map of ${total} chunks, lens ${lens === 'source' ? 'Document' : 'Health'}`}>
            <rect x="0" y="0" width={width} height={height} className="md-bg" />
            {drawn.map((d) => {
              const a = byId.get(d.a), b = byId.get(d.b)
              if (!a || !b) return null
              const focused = sel && (d.a === sel.id || d.b === sel.id)
              const [x1, y1] = at(a), [x2, y2] = at(b)
              const k = `${d.a}|${d.b}`
              if (isDuplicate(d.cosine)) return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} className={focused ? 'md-link md-link--focus' : 'md-link'} />
              const st = linkStyle(d.cosine, conn === 'all')
              return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} className="md-conn" style={{ opacity: st.opacity, strokeWidth: st.width }} />
            })}
            {map.points.map((p) => {
              const [x, y] = at(p)
              return (
                <g key={p.id}>
                  {freshIds?.has(p.id) && <circle style={{ cx: x, cy: y }} cx={x} cy={y} r={radius(p.id) + 5} className="md-ring md-glide" />}
                  {p.id === selected && <circle style={{ cx: x, cy: y }} cx={x} cy={y} r={radius(p.id) + 5} className="md-sel md-glide" />}
                  <circle style={{ cx: x, cy: y, fill: colour(p.id), color: colour(p.id) }} cx={x} cy={y} r={p.id === selected ? radius(p.id) + 1.5 : radius(p.id)} tabIndex={0} role="button"
                    aria-label={`${pointLabel(p)}, ${p.id}`}
                    className={`md-node md-glide${dim(p.id) ? ' md-node--dim' : ''}`}
                    onClick={() => select(p.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(p.id) } }}>
                    <title>{`${pointLabel(p)} · ${day(p.indexed_at)}`}</title>
                  </circle>
                </g>
              )
            })}
          </svg>
        </div>
        <Legend items={legend} label="Key" />
        <div className="md-suggest">
          <Callout tone={lens === 'health' && pairs ? 'warn' : 'info'} compact role="status">{suggestion[lens]}</Callout>
          {lens === 'health' && dupDocs.length > 0 && (
            <ul className="md-removable" aria-label="Documents that duplicate another document">
              {dupDocs.map((d) => (
                <li key={d.docId}>
                  <span><strong>{d.docName}</strong> is {formatRatio(d.dupShare)} near-identical to {d.of}.</span>
                  {removeButton(d)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <DetailPanel title={sel ? pointLabel(sel) : 'Chunk detail'} kind={sel ? <span className="dc-mono">{sel.id}</span> : undefined} onClose={sel ? () => select(null) : undefined} closeLabel="Clear focus" aria-label="Chunk detail"
        footer={sel && (
          <>
            <div className="dc-faint">Connected chunks</div>
            <div className="md-neigh">
              {connected.length === 0 ? <span className="dc-muted">None</span> : connected.map((n) => {
                const q = byId.get(n.id)
                return <NodeChip key={n.id} warn={isDuplicate(n.cosine)} tone={sourceTone.get(n.id) ?? 'muted'} label={q ? pointLabel(q) : n.id} tag={`cos ${formatScore(n.cosine)}`} onClick={() => select(n.id)} />
              })}
            </div>
          </>
        )}>
        {!sel ? <p className="dc-muted">Click a node to focus it. The rest dims and the chunks it connects to show here.</p> : (
          <>
            <div className="md-badges">
              <span className="dc-tag">{sel.source ?? 'no document'}</span>
              {neighbours.length > 0 && <span className="dc-tag dc-tag--warn">near-duplicate</span>}
              {stale && <span className="dc-tag">stale</span>}
              {neighbours.length === 0 && !stale && <span className="dc-tag dc-tag--ok">ok</span>}
            </div>
            <dl className="md-facts">
              <dt>Indexed</dt><dd>{sel.indexed_at ? formatDateTime(sel.indexed_at) : 'unknown'}</dd>
              {sel.type && <><dt>Type</dt><dd>{sel.type}</dd></>}
              {sel.team && <><dt>Team</dt><dd>{sel.team}</dd></>}
            </dl>
            {sel.snippet && <p className="md-snippet">{sel.snippet}</p>}
            {selDup && (
              <>
                <p className="md-snippet">{selDup.docName} is {formatRatio(selDup.dupShare)} near-identical to {selDup.of}.</p>
                {removeButton(selDup)}
              </>
            )}
          </>
        )}
      </DetailPanel>
    </div>
  )
}
