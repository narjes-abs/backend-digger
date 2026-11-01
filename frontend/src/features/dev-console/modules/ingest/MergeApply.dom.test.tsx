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

  it('runs removals and merges one after another and goes on after a failure', async () => {
    api.removeDocument.mockRejectedValue(new Error('is being indexed'))
    api.mergeDocuments.mockResolvedValue(counts(1, 2))
    const plan = buildApplyPlan(rows, lookup)
    const onBusy = vi.fn(), onFinished = vi.fn()
    render(<ApplyDialog plan={plan} previews={{ m: counts(1, 2) }} previewErrors={{}} onClose={() => undefined} onBusy={onBusy} onFinished={onFinished} />)
    const para = (re: RegExp) => screen.getByText((_, el) => el?.tagName === 'P' && re.test(el.textContent ?? ''))
    expect(para(/1 removal/)).toBeTruthy()
    expect(para(/1 merge/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('Apply')) })
    await waitFor(() => expect(screen.getByText('Finished')).toBeTruthy())
    expect(api.mergeDocuments).toHaveBeenCalledWith('n', 'm', expect.objectContaining({ chunks_moved: 1 }))
    expect(screen.getByText(/Failed: Remove dir\/a.md \(is being indexed\)/)).toBeTruthy()
    expect(screen.getByText('1 succeeded, 1 failed.')).toBeTruthy()
    expect(onBusy).toHaveBeenLastCalledWith(false)
    expect(onFinished).toHaveBeenCalled()
  })
})
