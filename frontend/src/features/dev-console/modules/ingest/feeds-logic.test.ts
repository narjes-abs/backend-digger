import { describe, expect, it } from 'vitest'
import type { FeedFile } from '../../../../api/dev-types'
import { feedActions, feedCounts, fileActions, filterFiles, failedErrorUrl, groupByCategory, nextShown, paginate, rawFileUrl, showCategoryHeadings } from './feeds-logic'

const file = (over: Partial<FeedFile> = {}): FeedFile => ({ name: 'a.json', category: 'file', status: 'indexed', chunks: 3, error: null, raw_path: null, failed_dir: null, log_line: null, ...over })

describe('feeds logic', () => {
  it('groups by category and shows headings only for several', () => {
    const one = groupByCategory([file(), file({ name: 'b' })])
    expect(one).toHaveLength(1)
    expect(one[0].files).toHaveLength(2)
    expect(showCategoryHeadings(one)).toBe(false)
    const many = groupByCategory([file(), file({ name: 'x', category: 'web' as never })])
    expect(many.map((g) => g.category)).toEqual(['file', 'web'])
    expect(showCategoryHeadings(many)).toBe(true)
  })
  it('paginates', () => {
    const items = Array.from({ length: 25 }, (_, i) => i)
    expect(paginate(items, 10)).toMatchObject({ left: 15 })
    expect(paginate(items, 10).visible).toHaveLength(10)
    expect(paginate(items, 30).left).toBe(0)
    expect(nextShown(10, 25, 10)).toBe(20)
    expect(nextShown(20, 25, 10)).toBe(25)
  })
  it('filters by status', () => {
    const fs = [file(), file({ status: 'failed' }), file({ status: 'flagged' })]
    expect(filterFiles(fs, 'all')).toHaveLength(3)
    expect(filterFiles(fs, 'failed')).toHaveLength(1)
  })
  it('shows only the actions that apply', () => {
    expect(fileActions(file())).toEqual([])
    const bad = file({ status: 'failed', error: { stage: 'loading', code: 'x', message: 'm' }, log_line: 4, raw_path: 'r', failed_dir: 'd' })
    expect(fileActions(bad).map((a) => a.id)).toEqual(['error-line', 'original', 'failed-copy'])
    expect(fileActions(file({ raw_path: 'r' })).map((a) => a.id)).toEqual(['original'])
    expect(feedActions({ run_id: 'r1' } as never)).toHaveLength(1)
    expect(feedActions({ run_id: '' } as never)).toHaveLength(0)
  })
  it('formats counts', () => {
    expect(feedCounts({ files_count: 1, chunks: 4, failed: 0 })).toBe('1 file, 4 chunks')
    expect(feedCounts({ files_count: 3, chunks: 4, failed: 1 })).toBe('3 files, 4 chunks, 1 failed')
  })
})

describe('file links', () => {
  it('builds the original-file url with encoding', () => {
    expect(rawFileUrl('http://api.test', 'data/raw/my file #1.pdf')).toBe('http://api.test/ingest/raw/file?path=data%2Fraw%2Fmy%20file%20%231.pdf')
  })
  it('trims trailing slashes of the base', () => {
    expect(rawFileUrl('http://api.test//', 'a.pdf')).toBe('http://api.test/ingest/raw/file?path=a.pdf')
  })
  it('points the failed copy at error.json inside the folder', () => {
    expect(failedErrorUrl('http://api.test/', 'data/failed/run 1#/a.pdf')).toBe('http://api.test/ingest/failed/file?path=data%2Ffailed%2Frun%201%23%2Fa.pdf%2Ferror.json')
  })
  it('does not double the slash when the folder ends with one', () => {
    expect(failedErrorUrl('http://api.test', 'data/failed/x/')).toBe('http://api.test/ingest/failed/file?path=data%2Ffailed%2Fx%2Ferror.json')
  })
})
