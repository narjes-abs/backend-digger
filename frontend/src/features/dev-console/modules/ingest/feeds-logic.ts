import type { Feed, FeedCategory, FeedFile, FeedFileStatus } from '../../../../api/dev-types'

export const FEEDS_PAGE = 5
export const FILES_PAGE = 10

/** Label per category: adding a category later is one entry here (plus the FeedCategory type). */
export const CATEGORY_LABEL: Record<FeedCategory, string> = { file: 'Files' }

export type FeedStatusFilter = FeedFileStatus | 'all'
export const FEED_FILE_STATUSES: FeedStatusFilter[] = ['all', 'indexed', 'failed', 'flagged']

export interface CategoryGroup { category: FeedCategory; files: FeedFile[] }

/** Groups a feed's files by category, keeping first-seen order. A heading is shown only when there is more than one group. */
export function groupByCategory(files: FeedFile[]): CategoryGroup[] {
  const groups: CategoryGroup[] = []
  for (const f of files) {
    const g = groups.find((x) => x.category === f.category)
    if (g) g.files.push(f)
    else groups.push({ category: f.category, files: [f] })
  }
  return groups
}

export function showCategoryHeadings(groups: CategoryGroup[]): boolean {
  return groups.length > 1
}

export function filterFiles(files: FeedFile[], status: FeedStatusFilter): FeedFile[] {
  return status === 'all' ? files : files.filter((f) => f.status === status)
}

/** First `shown` items and how many are left. */
export function paginate<T>(items: T[], shown: number): { visible: T[]; left: number } {
  const n = Math.max(0, shown)
  return { visible: items.slice(0, n), left: Math.max(0, items.length - n) }
}

/** Next page size to show, never above the total, and "left" count for the button label. */
export function nextShown(shown: number, total: number, page: number): number {
  return Math.min(total, shown + page)
}

export type FileActionId = 'error-line' | 'original' | 'failed-copy'

export interface FileAction { id: FileActionId; label: string }

/** Actions that apply to a file; the rest are hidden. */
export function fileActions(f: FeedFile): FileAction[] {
  const out: FileAction[] = []
  if (f.status === 'failed' && (f.log_line !== null || f.error)) out.push({ id: 'error-line', label: 'Open error line' })
  if (f.raw_path) out.push({ id: 'original', label: 'Open original' })
  if (f.failed_dir) out.push({ id: 'failed-copy', label: 'Open failed copy' })
  return out
}

/** Feed-level actions: the batch log is always available. */
export function feedActions(feed: Feed): Array<{ id: 'batch-log'; label: string }> {
  return feed.run_id ? [{ id: 'batch-log', label: 'Open batch log' }] : []
}

/** Counts line, e.g. "25 files, 255 chunks, 1 failed". */
export function feedCounts(feed: Pick<Feed, 'files_count' | 'chunks' | 'failed'>): string {
  const parts = [`${feed.files_count} ${feed.files_count === 1 ? 'file' : 'files'}`, `${feed.chunks} chunks`]
  if (feed.failed > 0) parts.push(`${feed.failed} failed`)
  return parts.join(', ')
}

const trimBase = (base: string) => base.replace(/\/+$/, '')

/** Link to the original file served by the backend. */
export function rawFileUrl(base: string, rawPath: string): string {
  return `${trimBase(base)}/ingest/raw/file?path=${encodeURIComponent(rawPath)}`
}

/** Link to error.json inside a failed-copy folder (the backend serves single files only). */
export function failedErrorUrl(base: string, failedDir: string): string {
  return `${trimBase(base)}/ingest/failed/file?path=${encodeURIComponent(`${failedDir.replace(/\/+$/, '')}/error.json`)}`
}
