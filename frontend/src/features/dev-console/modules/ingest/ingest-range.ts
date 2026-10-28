/** The page-level time range of the Data sources page: which documents, sources, feeds and failed rows count as "in range". */
import type { Feed } from '../../../../api/dev-types'
import type { IngestFailed } from '../../../../api/dev-real'
import { inRange, RANGE_TEXT } from './map/map-filter'
import type { TimeRange } from './map/map-filter'
import type { LiveDocument, LiveDocStatus, LiveSource } from '../../../../api/ingest-types'

export type { TimeRange }
export const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: 'all', label: 'All' },
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 d' },
  { value: '30d', label: '30 d' },
]

/** The `?range=` value; anything unknown is All. */
export function parseRange(raw: string | null): TimeRange {
  return RANGE_OPTIONS.find((r) => r.value === raw)?.value ?? 'all'
}

/** The time a document counts at for a range: its index date, or for a failed file (no index date) when it failed, as in the Failures tab. */
export function docTime(d: LiveDocument): string | null {
  return d.status === 'failed' ? d.failed_at ?? d.updated_at : d.updated_at
}

/** Documents last indexed (`updated_at`), or failed (`failed_at`), inside the range. */
export function docsInRange(docs: LiveDocument[], range: TimeRange, now: number): LiveDocument[] {
  return range === 'all' ? docs : docs.filter((d) => inRange(docTime(d), range, now))
}

/** Feeds that started inside the range. */
export function feedsInRange(feeds: Feed[], range: TimeRange, now: number): Feed[] {
  return range === 'all' ? feeds : feeds.filter((f) => inRange(f.started_at, range, now))
}

/** Failed and flagged rows whose time is inside the range. */
export function failedInRange(data: IngestFailed, range: TimeRange, now: number): IngestFailed {
  if (range === 'all') return data
  return { ...data, errors: data.errors.filter((e) => inRange(e.at, range, now)), flags: data.flags.filter((f) => inRange(f.at, range, now)) }
}

/** Sources that have in-range documents, with counts taken from those documents only. `docs` must already be in range. */
export function sourcesInRange(sources: LiveSource[], docs: LiveDocument[], range: TimeRange): LiveSource[] {
  if (range === 'all') return sources
  return sources.flatMap((s) => {
    const mine = docs.filter((d) => d.source_id === s.id)
    if (mine.length === 0) return []
    const n = (st: LiveDocStatus) => mine.filter((d) => d.status === st).length
    const status: LiveDocStatus = n('failed') ? 'failed' : n('stale') ? 'stale' : n('indexing') ? 'indexing' : 'indexed'
    const times = mine.flatMap((d) => (d.updated_at ? [d.updated_at] : []))
    const last = times.length ? times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : s.last_indexed
    return [{ ...s, documents: mine.length, chunks: mine.reduce((t, d) => t + d.chunks, 0), failed: n('failed'), stale_docs: n('stale'), status, last_indexed: last }]
  })
}

/** "Showing the last 7 days: 3 of 12 documents". */
export function rangeLine(range: TimeRange, shown: number, total: number): string {
  return `Showing ${RANGE_TEXT[range]}: ${shown} of ${total} ${total === 1 ? 'document' : 'documents'}`
}

/** Empty-state wording: a range makes "nothing yet" into "nothing in this range". */
export const emptyText = (range: TimeRange, plain: string): string => (range === 'all' ? plain : 'Nothing in this range.')
