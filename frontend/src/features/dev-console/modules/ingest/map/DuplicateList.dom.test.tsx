// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DuplicateList } from './DuplicateList'
import { JobProgress } from '../../../../../design-system'
import type { DupDoc } from './duplicate-rule'
import type { DocRef } from './dup-list'
import { chunkDups } from './chunk-dups'
import type { ChunkDup } from './chunk-dups'
import type { VectorPoint } from '../../../../../api/dev-real'

const d = (id: string, of: string, share: number, dir = 'dir/'): DupDoc => ({ docId: id, docName: `${dir}${id}.md`, dupShare: share, of: `${dir}${of}.md`, ofId: of, chunks: 10 })
const docs = [d('b', 'a', 1), d('a', 'b', 1), d('m', 'n', 0.9)]
const lookup = (id: string): DocRef => ({ id, name: `dir/${id}.md`, chunks: id === 'n' ? 12 : 10 })

afterEach(cleanup)

describe('DuplicateList', () => {
  it('shows short names with the percentage, full path on hover, 100% first', () => {
    render(<DuplicateList dupDocs={docs} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    expect(screen.getByText('dir/a.md ≈ dir/b.md · 100%').getAttribute('title')).toBe('dir/a.md ≈ dir/b.md')
    expect(screen.getByText('dir/m.md ≈ dir/n.md · 90%')).toBeTruthy()
  })
  it('every row has a checkbox, also partial rows and rows behind "Show more", and select all covers them', () => {
    const many = Array.from({ length: 25 }, (_, i) => d(`p${String(i).padStart(2, '0')}`, `q${i}`, 0.9))
    const onApply = vi.fn()
    render(<DuplicateList dupDocs={many} lookup={(id) => ({ id, name: id, chunks: 10 })} onApply={onApply} onMerge={() => undefined} />)
    expect(screen.getAllByRole('checkbox')).toHaveLength(11) // 10 rows + select all
    fireEvent.click(screen.getByText('Show 10 more'))
    expect(screen.getAllByRole('checkbox')).toHaveLength(21)
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByText('Apply suggested (25)'))
    expect(onApply.mock.calls[0][0]).toHaveLength(25)
  })
  it('Select all ticks every row (both rows of a pair), the button counts the actions that will run', () => {
    render(<DuplicateList dupDocs={docs} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    fireEvent.click(screen.getByLabelText('Select all'))
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes).toHaveLength(4)
    expect(boxes.every((b) => b.checked)).toBe(true)
    expect(screen.getByText('Apply suggested (2)')).toBeTruthy() // 3 rows ticked, pair a|b runs once
    fireEvent.click(screen.getByLabelText('Select all'))
    expect((screen.getAllByRole('checkbox') as HTMLInputElement[]).some((b) => b.checked)).toBe(false)
  })
  it('Apply suggested passes every ticked row (the plan runs a pair once), and Merge is enabled when not busy', () => {
    const onApply = vi.fn(), onMerge = vi.fn()
    render(<DuplicateList dupDocs={docs} lookup={lookup} onApply={onApply} onMerge={onMerge} />)
    const merge = screen.getByLabelText('Merge dir/m.md with dir/n.md') as HTMLButtonElement
    expect(merge.disabled).toBe(false)
    fireEvent.click(merge)
    expect(onMerge).toHaveBeenCalledWith(docs[2])
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByText('Apply suggested (2)')) // 3 rows ticked: pair a|b runs once, m|n once
    expect(onApply.mock.calls[0][0].map((x: DupDoc) => x.docId).sort()).toEqual(['a', 'b', 'm'])
  })
  it('everything is disabled while busy, with the reason on hover', () => {
    render(<DuplicateList dupDocs={docs} lookup={lookup} busy onApply={() => undefined} onMerge={() => undefined} />)
    const merge = screen.getByLabelText('Merge dir/m.md with dir/n.md') as HTMLButtonElement
    expect(merge.disabled).toBe(true)
    expect(merge.title).toMatch(/in progress/)
  })
  it('has a Docs / Chunks / All switch, and the heading splits matched chunks into 100% and a close range that starts at the 97% merge threshold', () => {
    const c = (id: string, cosine: number): ChunkDup => ({ key: `k${id}|d${id}`, keepId: `k${id}`, dropId: `d${id}`, keepName: 'a/x.json', dropName: 'b/x.json', keepIndex: 1, dropIndex: 2, cosine })
    render(<DuplicateList dupDocs={[d('m', 'n', 0.9)]} chunkDups={[c('1', 1), c('2', 0.98)]} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    expect(screen.getByText('Duplicates (1 = 100%, 2 = 90–99%)')).toBeTruthy() // the two numbers add up to All (3)
    fireEvent.click(screen.getByRole('button', { name: 'Docs (1)' }))
    expect(screen.getByText('Duplicates (0 = 100%, 1 = 90–99%)')).toBeTruthy() // the heading follows the switch
    fireEvent.click(screen.getByRole('button', { name: 'Chunks (2)' }))
    expect(screen.getByText('Duplicates (1 = 100%, 1 = 97–99%)')).toBeTruthy()
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0)
  })
  it('lists chunk pairs beside documents, exact first, and applies both kinds from one button', () => {
    const c = (id: string, cosine: number): ChunkDup => ({ key: `k${id}|d${id}`, keepId: `k${id}`, dropId: `d${id}`, keepName: 'a/x.json', dropName: 'b/x.json', keepIndex: 1, dropIndex: 2, cosine })
    const onApply = vi.fn()
    render(<DuplicateList dupDocs={[d('m', 'n', 0.9)]} chunkDups={[c('1', 1), c('2', 0.98)]} lookup={lookup} onApply={onApply} onMerge={() => undefined} />)
    expect(screen.getByText('Duplicates (1 = 100%, 2 = 90–99%)')).toBeTruthy()
    expect(screen.getAllByText(/a\/x.json #1 ≈ b\/x.json #2/)).toHaveLength(2)
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByText('Apply suggested (3)'))
    expect(onApply.mock.calls[0][0]).toHaveLength(1)
    expect(onApply.mock.calls[0][1]).toHaveLength(2)
  })
  it('a chunk with 3 copies: heading, switch, rows and Apply all say 2', () => {
    const pt = (id: string, source: string, at: string): VectorPoint => ({ id, x: 0, y: 0, source, type: null, team: null, status: null, api_key: null, indexed_at: at, snippet: '', chunk_index: 0 })
    const rows = chunkDups({ points: [pt('x', 'a/x.md', '2026-01-01'), pt('y', 'b/x.md', '2026-01-02'), pt('z', 'c/x.md', '2026-01-03')],
      duplicates: [{ a: 'x', b: 'y', cosine: 1 }, { a: 'x', b: 'z', cosine: 1 }, { a: 'y', b: 'z', cosine: 1 }, { a: 'z', b: 'y', cosine: 1 }] })
    render(<DuplicateList dupDocs={[]} chunkDups={rows} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    expect(screen.getByText('Duplicates (2 = 100%)')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chunks (2)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'All (2)' })).toBeTruthy()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3) // 2 rows + select all
    fireEvent.click(screen.getByLabelText('Select all'))
    expect(screen.getByText('Apply suggested (2)')).toBeTruthy()
  })
  it('says in one line what a row is', () => {
    render(<DuplicateList dupDocs={docs} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    expect(screen.getByText(/Each row is one thing to clean up/)).toBeTruthy()
  })
  it('the Chunks filter hides the documents', () => {
    const c: ChunkDup = { key: 'k|d', keepId: 'k', dropId: 'd', keepName: 'a/x.json', dropName: 'b/x.json', keepIndex: 1, dropIndex: 2, cosine: 1 }
    render(<DuplicateList dupDocs={docs} chunkDups={[c]} lookup={lookup} onApply={() => undefined} onMerge={() => undefined} />)
    fireEvent.click(screen.getByText(/^Chunks \(1\)/))
    expect(screen.queryByText('dir/m.md ≈ dir/n.md · 90%')).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  })
  describe('with the duplicates job', () => {
    const c = (id: string, cosine = 1): ChunkDup => ({ key: `k${id}|d${id}`, keepId: `k${id}`, dropId: `d${id}`, keepName: 'a/x.json', dropName: 'b/x.json', keepIndex: 1, dropIndex: Number(id), cosine })
    const none = new Set<string>()
    it('hides the rows the job has already removed, and the counts go down with them', () => {
      const chunks = [c('1'), c('2'), c('3')]
      const { rerender } = render(<DuplicateList dupDocs={docs} chunkDups={chunks} lookup={lookup} removedDocIds={none} removedChunkIds={none} onApply={() => undefined} onMerge={() => undefined} />)
      expect(screen.getByText('Duplicates (5 = 100%, 1 = 90–99%)')).toBeTruthy()
      fireEvent.click(screen.getByLabelText('Select all'))
      expect(screen.getByText('Apply suggested (5)')).toBeTruthy() // pair a|b once, m|n once, 3 chunks
      rerender(<DuplicateList dupDocs={docs} chunkDups={chunks} lookup={lookup} removedDocIds={new Set(['b'])} removedChunkIds={new Set(['d2'])} onApply={() => undefined} onMerge={() => undefined} />)
      expect(screen.getByText('Duplicates (2 = 100%, 1 = 90–99%)')).toBeTruthy() // both rows of the a|b pair and one chunk are gone
      expect(screen.queryByText('dir/a.md ≈ dir/b.md · 100%')).toBeNull()
      expect(screen.getByText('dir/m.md ≈ dir/n.md · 90%')).toBeTruthy()
      expect(screen.getAllByText(/a\/x.json #1 ≈ b\/x.json #1/)).toHaveLength(1)
      expect(screen.queryByText(/#2 ≈/)).toBeNull()
      expect(screen.queryByText(/b\/x.json #2/)).toBeNull()
      expect(screen.getByText('Apply suggested (3)')).toBeTruthy() // the selection follows the rows that are left
      expect((screen.getByLabelText('Select all') as HTMLInputElement).checked).toBe(true)
    })
    it('shows the progress box above the list, also when every row is gone', () => {
      const { rerender } = render(<DuplicateList dupDocs={docs} lookup={lookup} progress={<JobProgress state="running" total={1149} done={320} failed={0} left={829} />} onApply={() => undefined} onMerge={() => undefined} />)
      expect(screen.getByText('Running 1149 - 320 done, 829 left').getAttribute('role')).toBe('status')
      rerender(<DuplicateList dupDocs={docs} lookup={lookup} removedDocIds={new Set(['a', 'b', 'm', 'n'])} progress={<JobProgress state="done" total={3} done={3} failed={0} left={0} />} onApply={() => undefined} onMerge={() => undefined} />)
      expect(screen.getByText('Duplicates (0 = 100%)')).toBeTruthy()
      expect(screen.getByText('Done - 3 done')).toBeTruthy()
    })
    it('disables every action while the job runs and says why on hover', () => {
      render(<DuplicateList dupDocs={docs} lookup={lookup} busy busyReason="A duplicates job is running." onApply={() => undefined} onMerge={() => undefined} />)
      const remove = screen.getAllByText('Remove duplicate')[0] as HTMLButtonElement
      expect(remove.disabled).toBe(true)
      expect(remove.title).toBe('A duplicates job is running.')
      expect((screen.getByLabelText('Select all') as HTMLInputElement).disabled).toBe(true)
      expect((screen.getByText(/^Apply suggested/) as HTMLButtonElement).disabled).toBe(true)
    })
  })
})
