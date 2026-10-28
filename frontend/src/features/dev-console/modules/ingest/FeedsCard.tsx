import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Feed, FeedFile, FeedFileStatus } from '../../../../api/dev-types'
import { formatAgo } from '../../../../api/dev-logic'
import { RawLogLink } from '../../components'
import { useDevClient } from '../../context'
import { DEV_API_URL, isRealDevApi } from '../../../../api/dev-real'
import { ActionsMenu, MenuLink } from './ActionsMenu'
import type { MenuItem } from './ActionsMenu'
import { CATEGORY_LABEL, FEED_FILE_STATUSES, FEEDS_PAGE, FILES_PAGE, failedErrorUrl, feedActions, feedCounts, fileActions, filterFiles, groupByCategory, nextShown, paginate, rawFileUrl, showCategoryHeadings } from './feeds-logic'
import type { FeedStatusFilter } from './feeds-logic'
import { batchLog, errorLineLog } from './logrefs'
import { ScrollList } from '../../../../design-system'

const FILE_TONE: Record<FeedFileStatus, string> = { indexed: 'dc-tag--ok', failed: 'dc-tag--bad', flagged: 'dc-tag--warn' }
const FEED_TONE = (s: string) => (s === 'failed' ? 'dc-tag--bad' : s === 'completed' ? 'dc-tag--ok' : '')

/** Documents, grouped by feed (one ingest run), then by category. */
export function FeedsCard({ fetchFeeds, title = 'Documents', headingId = 'ingest-h-docs' }: { fetchFeeds?: (limit: number, offset: number) => Promise<Feed[]>; title?: string; headingId?: string }) {
  const client = useDevClient()
  const [params, setParams] = useSearchParams()
  const raw = params.get('status')
  const status: FeedStatusFilter = (FEED_FILE_STATUSES as string[]).includes(raw ?? '') ? (raw as FeedStatusFilter) : 'all'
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

  function setStatus(v: string) {
    const next = new URLSearchParams(params)
    if (v === 'all') next.delete('status'); else next.set('status', v)
    setParams(next, { replace: true })
  }

  return (
    <div className="dc-card">
      <div className="dc-card__head">
        <h2 className="dc-card__title" id={headingId}>{title}</h2>
        <label className="ingest-filter">Status
          <select className="dc-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            {FEED_FILE_STATUSES.map((s) => <option key={s} value={s}>{s === 'all' ? 'All' : s}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="dc-error" role="alert">{error} <button type="button" className="dc-btn dc-btn--sm" onClick={() => void load(feeds.length)}>Retry</button></p>}
      {notice && <p className="dc-muted" role="status" style={{ fontSize: 13 }}>{notice}</p>}
      {!error && loading && feeds.length === 0 && <p className="dc-empty" role="status">Loading...</p>}
      {!loading && !error && feeds.length === 0 && <p className="dc-empty">No feeds yet. Add data above.</p>}
      <div className="feed-list">
        {feeds.map((f) => <FeedBlock key={f.run_id} feed={f} status={status} onPath={(label, p) => setNotice(`${label}: ${p}`)} />)}
      </div>
      {more && feeds.length > 0 && (
        <p><button type="button" className="dc-btn dc-btn--sm" disabled={loading} onClick={() => void load(feeds.length)}>{loading ? 'Loading…' : 'Load more feeds'}</button></p>
      )}
    </div>
  )
}

function FeedBlock({ feed, status, onPath }: { feed: Feed; status: FeedStatusFilter; onPath: (label: string, path: string) => void }) {
  const files = filterFiles(feed.files, status)
  const groups = groupByCategory(files)
  const headings = showCategoryHeadings(groups)
  const [shown, setShown] = useState<Record<string, number>>({})
  const menu: MenuItem[] = feedActions(feed).map((a) => ({
    key: a.id,
    node: (p) => <RawLogLink log={batchLog(feed)} className={p.className}>{a.label}</RawLogLink>,
  }))
  // a feed with no file matching the filter is hidden, unless no filter is on
  if (status !== 'all' && files.length === 0) return null
  const hid = `feed-${feed.run_id}`
  return (
    <details className="feed" open>
      <summary className="feed__sum" id={hid}>
        <span className="feed__title">{formatAgo(feed.started_at)}</span>
        <span className="feed__counts">{feedCounts(feed)}</span>
        <span className={`dc-tag ${FEED_TONE(feed.status)}`}>{feed.status}</span>
      </summary>
      <div className="feed__bar"><ActionsMenu label={`Actions for the feed from ${formatAgo(feed.started_at)}`} items={menu} /></div>
      {groups.map((g) => {
        const shownN = shown[g.category] ?? FILES_PAGE
        const { visible, left } = paginate(g.files, shownN)
        return (
          <section key={g.category} aria-label={headings ? CATEGORY_LABEL[g.category] : undefined}>
            {headings && <h3 className="feed__cat">{CATEGORY_LABEL[g.category]}</h3>}
            <ScrollList label={headings ? `${CATEGORY_LABEL[g.category]} files` : 'Files'} fit height={260} moreCount={Math.min(FILES_PAGE, left)} onMore={() => setShown((s) => ({ ...s, [g.category]: nextShown(shownN, g.files.length, FILES_PAGE) }))}>
              <ul className="feed__files">
                {visible.map((file) => <FileRow key={file.name} file={file} onPath={onPath} />)}
              </ul>
            </ScrollList>
          </section>
        )
      })}
    </details>
  )
}

function FileRow({ file, onPath }: { file: FeedFile; onPath: (label: string, path: string) => void }) {
  const items: MenuItem[] = fileActions(file).map((a) => ({
    key: a.id,
    node: (p) => {
      if (a.id === 'error-line') return <RawLogLink log={errorLineLog(file)} className={p.className}>{a.label}</RawLogLink>
      const path = (a.id === 'original' ? file.raw_path : file.failed_dir) ?? ''
      if (isRealDevApi()) {
        const href = a.id === 'original' ? rawFileUrl(DEV_API_URL, path) : failedErrorUrl(DEV_API_URL, path)
        return <MenuLink href={href} className={p.className} tabIndex={p.tabIndex} onClick={p.onClick}>{a.label}</MenuLink>
      }
      return <button type="button" className={p.className} role={p.role} tabIndex={p.tabIndex} onClick={() => { p.onClick(); onPath(`${a.id === 'original' ? 'Original' : 'Failed copy'} of ${file.name}`, path) }}>{a.label}</button>
    },
  }))
  return (
    <li className="feed__file">
      <div className="feed__row">
        <span className="ingest-name">{file.name}</span>
        <span className={`dc-tag ${FILE_TONE[file.status]}`}>{file.status}</span>
        <span className="dc-muted feed__chunks">{file.chunks} chunks</span>
        <ActionsMenu label={`Actions for ${file.name}`} items={items} />
      </div>
      {file.error && <p className="feed__err">{file.error.stage} · {file.error.code} · {file.error.message}</p>}
    </li>
  )
}
