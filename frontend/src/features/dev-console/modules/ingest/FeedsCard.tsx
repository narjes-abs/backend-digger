import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Feed, FeedFile, FeedFileStatus } from '../../../../api/dev-types'
import { formatAgo } from '../../../../api/dev-logic'
import { RawLogLink } from '../../components'
import { useDevClient } from '../../context'
import { feedFileHref } from '../../../../api/ingest-api'
import { CATEGORY_LABEL, FEEDS_PAGE, FILES_PAGE, feedActions, feedCounts, fileActions, groupByCategory, showCategoryHeadings } from './feeds-logic'
import { batchLog, errorLineLog } from './logrefs'
import { emptyText, feedsInRange } from './ingest-range'
import type { TimeRange } from './ingest-range'
import { ActionLink, actionLinkClass, Fold, RowActions, ScrollList, StatusTag } from '../../../../design-system'
import type { ListColumn } from '../../../../design-system'

const FILE_TONE: Record<FeedFileStatus, 'ok' | 'bad' | 'warn'> = { indexed: 'ok', failed: 'bad', flagged: 'warn' }
const REVEAL_MAX_FEEDS = 100
const FEED_TONE = (s: string) => (s === 'failed' ? 'bad' : s === 'completed' ? 'ok' : undefined)

/** Documents, grouped by feed (one ingest run), then by category. */
export function FeedsCard({ fetchFeeds, title = 'Documents', headingId = 'ingest-h-docs', range = 'all', reveal, onRevealed, now }: {
  /** the clock for "ago" (the real one by default; demo mode passes the mock clock) */
  now?: Date
  fetchFeeds?: (limit: number, offset: number) => Promise<Feed[]>; title?: string; headingId?: string
  /** page-level time range: only feeds that started inside it are listed */
  range?: TimeRange
  /** run id to scroll to and open; more pages are loaded until it is found (up to REVEAL_MAX_FEEDS) */
  reveal?: string
  onRevealed?: () => void
}) {
  const client = useDevClient()
  const [feeds, setFeeds] = useState<Feed[]>([])
  const [more, setMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()

  const load = useCallback(async (offset: number) => {
    setLoading(true)
    setError(undefined)
    try {
      const page = fetchFeeds ? await fetchFeeds(FEEDS_PAGE, offset) : await client.listFeeds({ limit: FEEDS_PAGE, offset })
      setFeeds((cur) => (offset === 0 ? page : [...cur, ...page]))
      setMore(page.length === FEEDS_PAGE)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the feeds.')
    } finally {
      setLoading(false)
    }
  }, [client, fetchFeeds])
  useEffect(() => { void load(0) }, [load])
  const shown = useMemo(() => feedsInRange(feeds, range, Date.now()), [feeds, range])

  useEffect(() => {
    if (!reveal || loading || error) return
    if (feeds.some((f) => f.run_id === reveal)) {
      const el = document.getElementById(`feed-${reveal}`)
      const box = el?.closest('details')
      if (box) box.open = true
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      setNotice(undefined)
      onRevealed?.()
    } else if (more && feeds.length < REVEAL_MAX_FEEDS) void load(feeds.length)
    else { setNotice('That run is older than the loaded feeds.'); onRevealed?.() }
  }, [reveal, feeds, more, loading, error, load, onRevealed])

  return (
    <div className="dc-card">
      <div className="dc-card__head">
        <h2 className="dc-card__title" id={headingId}>{title}</h2>
      </div>
      {error && <p className="dc-error" role="alert">{error} <button type="button" className="dc-btn dc-btn--sm" onClick={() => void load(feeds.length)}>Retry</button></p>}
      {notice && <p className="dc-muted" role="status" style={{ fontSize: 13 }}>{notice}</p>}
      {!error && loading && feeds.length === 0 && <p className="dc-empty" role="status">Loading...</p>}
      {!loading && !error && shown.length === 0 && (feeds.length === 0 ? <p className="dc-empty">{emptyText(range, 'No feeds yet. Add data above.')}</p> : <p className="dc-empty">Nothing in this range.</p>)}
      <div className="feed-list">
        {shown.map((f) => <FeedBlock key={f.run_id} feed={f} now={now} onPath={(label, p) => setNotice(`${label}: ${p}`)} />)}
      </div>
      {more && feeds.length > 0 && (
        <p><button type="button" className="dc-btn dc-btn--sm" disabled={loading} onClick={() => void load(feeds.length)}>{loading ? 'Loading…' : 'Load more feeds'}</button></p>
      )}
    </div>
  )
}

function FeedBlock({ feed, now, onPath }: { feed: Feed; now?: Date; onPath: (label: string, path: string) => void }) {
  const groups = groupByCategory(feed.files)
  const headings = showCategoryHeadings(groups)
  const ago = formatAgo(feed.started_at, now)
  const title = (
    <span className="feed__sum" id={`feed-${feed.run_id}`}>
      <span className="feed__title">{ago}</span>
      <span className="feed__counts">{feedCounts(feed)}</span>
      <StatusTag tone={FEED_TONE(feed.status)}>{feed.status}</StatusTag>
    </span>
  )
  return (
    <Fold title={title} open boxed strong>
      <div className="feed__body">
      <RowActions>
        {feedActions(feed).map((a) => (
          <RawLogLink key={a.id} log={batchLog(feed)} className={actionLinkClass()}>{a.label}</RawLogLink>
        ))}
      </RowActions>
      {groups.map((g) => (
        <section key={g.category} aria-label={headings ? CATEGORY_LABEL[g.category] : undefined}>
          {headings && <h3 className="feed__cat">{CATEGORY_LABEL[g.category]}</h3>}
          <FileTable label={headings ? `${CATEGORY_LABEL[g.category]} files` : 'Files'} files={g.files} onPath={onPath} />
        </section>
      ))}
      </div>
    </Fold>
  )
}

const COLUMNS: ListColumn<FeedFile>[] = [
  {
    key: 'name',
    header: 'File',
    cell: (f) => (
      <>
        <span className="ingest-name">{f.name}</span>
        {f.error && <p className="feed__err">{f.error.stage} · {f.error.code} · {f.error.message}</p>}
      </>
    ),
  },
  { key: 'status', header: 'Status', width: 88, cell: (f) => <StatusTag tone={FILE_TONE[f.status]}>{f.status}</StatusTag> },
  { key: 'chunks', header: 'Chunks', width: 84, cell: (f) => <span className="dc-muted">{f.chunks} chunks</span> },
]

function FileTable({ label, files, onPath }: { label: string; files: FeedFile[]; onPath: (label: string, path: string) => void }) {
  return (
    <ScrollList
      label={label}
      height={260}
      page={FILES_PAGE}
      rows={files}
      rowKey={(f) => f.name}
      columns={COLUMNS}
      actions={(f) => <FileActions file={f} onPath={onPath} />}
    />
  )
}

function FileActions({ file, onPath }: { file: FeedFile; onPath: (label: string, path: string) => void }) {
  return (
    <>
      {fileActions(file).map((a) => {
        if (a.id === 'error-line') return <RawLogLink key={a.id} log={errorLineLog(file)} className={actionLinkClass()}>{a.label}</RawLogLink>
        const original = a.id === 'original'
        const path = (original ? file.raw_path : file.failed_dir) ?? ''
        const href = feedFileHref(original ? 'original' : 'failed', path)
        if (href) {
          return <a key={a.id} href={href} target="_blank" rel="noopener noreferrer" className={actionLinkClass()}>{a.label}</a>
        }
        return <ActionLink key={a.id} aria-label={`${a.label}: ${file.name}`} onClick={() => onPath(`${original ? 'Original' : 'Failed copy'} of ${file.name}`, path)}>{a.label}</ActionLink>
      })}
    </>
  )
}
