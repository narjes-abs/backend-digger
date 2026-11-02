// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ previewMerge: vi.fn(), mergeDocuments: vi.fn(), removeDocument: vi.fn() }))
vi.mock('../../../../api/ingest-api', () => api)

import { ApplyDialog } from './ApplyDialog'
import { MergeDialog } from './MergeDialog'
import { buildApplyPlan } from './map/dup-list'
import type { DupDoc } from './map/duplicate-rule'

const counts = (moved: number, dropped: number) => ({ chunks_moved: moved, chunks_dropped: dropped, document_removed: true, dry_run: true, keep: { id: 'k', name: 'k', chunks_before: 5, chunks_after: 5 + moved }, drop: { id: 'd', name: 'd', chunks: moved + dropped } })
const doc = (id: string, chunks: number) => ({ id, name: `dir/${id}.md`, chunks, source: 's', source_id: 's', type: 'md', size: 1, status: 'indexed', updated_at: null, error: null, last_run_id: null, failed_at: null }) as never

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset())
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(cleanup)

describe('MergeDialog', () => {
  it('opens, previews with the document that has more chunks kept, and merges with the preview counts', async () => {
    api.previewMerge.mockResolvedValue(counts(2, 3))
    api.mergeDocuments.mockResolvedValue(counts(2, 3))
    const onDone = vi.fn()
    render(<MergeDialog a={doc('a', 4)} b={doc('b', 9)} onClose={() => undefined} onDone={onDone} />)
    expect(screen.getByText('Merge two documents')).toBeTruthy()
    await waitFor(() => expect(api.previewMerge).toHaveBeenCalledWith('b', 'a'))
    const confirm = await screen.findByText('Merge', { selector: 'button.dc-btn--danger' })
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    await act(async () => { fireEvent.click(confirm) })
    expect(api.mergeDocuments).toHaveBeenCalledWith('b', 'a', expect.objectContaining({ chunks_moved: 2, chunks_dropped: 3 }))
    expect(onDone).toHaveBeenCalled()
  })
})

describe('ApplyDialog', () => {
  const rows: DupDoc[] = [
    { docId: 'a', docName: 'dir/a.md', dupShare: 1, of: 'dir/z.md', ofId: 'z', chunks: 4 },
    { docId: 'm', docName: 'dir/m.md', dupShare: 0.9, of: 'dir/n.md', ofId: 'n', chunks: 10 },
  ]
  const lookup = (id: string) => ({ id, name: `dir/${id}.md`, chunks: id === 'n' ? 9 : 4 })
  const plan = buildApplyPlan(rows, lookup)
  const chunkOps = [
    { action: 'remove' as const, pairs: [{ keep_id: 'k1', drop_id: 'd1' }, { keep_id: 'k2', drop_id: 'd2' }], expected: 2 },
    { action: 'merge' as const, pairs: [{ keep_id: 'k3', drop_id: 'd3' }], expected: 1 },
    { action: 'remove' as const, pairs: [{ keep_id: 'k4', drop_id: 'd4' }], expected: 0, error: 'chunks changed' },
  ]

  it('shows what will happen, queues the whole plan as one job in order, and closes', async () => {
    const onStart = vi.fn().mockResolvedValue(undefined), onClose = vi.fn()
    render(<ApplyDialog plan={plan} previews={{ m: counts(1, 2) }} previewErrors={{}} chunkOps={chunkOps} onClose={onClose} onStart={onStart} />)
    const para = (re: RegExp) => screen.getByText((_, el) => el?.tagName === 'P' && re.test(el.textContent ?? ''))
    expect(para(/1 removal/)).toBeTruthy()
    expect(para(/1 merge/)).toBeTruthy()
    expect(para(/2 duplicate chunks/)).toBeTruthy()
    expect(screen.getByText(/1 chunk removals cannot run: chunks changed/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('Apply')) })
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart.mock.calls[0][0]).toEqual([
      { kind: 'remove_document', doc_id: 'a', label: 'Remove dir/a.md' },
      { kind: 'merge_documents', keep_id: 'n', drop_id: 'm', expected: { chunks_moved: 1, chunks_dropped: 2 }, label: 'Merge dir/m.md into dir/n.md' },
      { kind: 'chunks', action: 'remove', pairs: chunkOps[0].pairs, expected_removed: 2, label: 'Remove 2 duplicate chunks' },
      { kind: 'chunks', action: 'merge', pairs: chunkOps[1].pairs, expected_removed: 1, label: 'Merge 1 close chunk' },
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open and shows the backend message when the job cannot be queued', async () => {
    const onStart = vi.fn().mockRejectedValue(new Error('A duplicates job is already running (id j9).')), onClose = vi.fn()
    render(<ApplyDialog plan={plan} previews={{ m: counts(1, 2) }} previewErrors={{}} onClose={onClose} onStart={onStart} />)
    await act(async () => { fireEvent.click(screen.getByText('Apply')) })
    expect(screen.getByRole('alert').textContent).toBe('A duplicates job is already running (id j9).')
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByText('Apply') as HTMLButtonElement).disabled).toBe(false) // can try again
  })

  it('cannot apply when nothing can run', () => {
    render(<ApplyDialog plan={buildApplyPlan([], lookup)} previews={{}} previewErrors={{}} onClose={() => undefined} onStart={vi.fn()} />)
    expect((screen.getByText('Apply') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Nothing can run.')).toBeTruthy()
  })
})
