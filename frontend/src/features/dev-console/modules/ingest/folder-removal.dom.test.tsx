// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backend, flush, job, mockDialogElement, RemovalHarness, reply } from './removal-test-kit'

beforeEach(() => { vi.useFakeTimers(); mockDialogElement() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const bar = () => screen.getByRole('progressbar')
const chip = (name: string) => screen.getByRole('button', { name: `Remove ${name}` }) as HTMLButtonElement

/** Opens the dialog for paypal, types the name, confirms, and waits until the job is polled once. */
async function startRemoval(reload = vi.fn()) {
  render(<RemovalHarness reload={reload} />)
  fireEvent.click(chip('paypal'))
  await flush()
  fireEvent.change(screen.getByLabelText(/Type paypal to confirm/), { target: { value: 'paypal' } })
  fireEvent.click(screen.getByRole('button', { name: 'Remove everything' }))
  await flush()
  return reload
}
const closeDialog = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))

describe('a folder removal outlives its dialog', () => {
  it('keeps polling and reloading every 5 seconds after the dialog is closed, and shows the progress next to the page', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    const reload = await startRemoval()
    closeDialog()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bar().getAttribute('aria-label')).toBe('Removing paypal')
    expect(screen.getByText('1 of 5 documents. queued')).toBeTruthy()
    const polls = () => f.mock.calls.filter(([u]) => String(u).endsWith('/jobs/j1')).length

    f.answer(job({ done: 3, message: 'Deleting documents' }))
    await flush(1000)
    expect(bar().getAttribute('aria-valuenow')).toBe('3')
    expect(screen.getByText('3 of 5 documents. Deleting documents')).toBeTruthy()
    const before = polls()
    await flush(4000)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(polls()).toBeGreaterThan(before)
    await flush(5000)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('shows the summary when it finishes while closed, reloads once more, and stops after Dismiss', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    const reload = await startRemoval()
    closeDialog()
    f.answer(job({ status: 'done', done: 5, message: 'Removed' }))
    await flush(1000)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Removed 5 documents and 120 chunks of paypal. Removed')
    const reloads = reload.mock.calls.length
    expect(reloads).toBeGreaterThanOrEqual(1)
    await flush(10_000)
    expect(reload).toHaveBeenCalledTimes(reloads)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(chip('docs').disabled).toBe(false)
  })

  it('reopens the dialog with the live progress', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    await startRemoval()
    closeDialog()
    f.answer(job({ done: 4, message: 'Deleting documents' }))
    await flush(2000)
    fireEvent.click(screen.getByRole('button', { name: 'Show progress' }))
    expect(screen.queryByText('Removing paypal')).toBeNull() // the indicator makes room for the dialog
    expect(bar().getAttribute('aria-label')).toBe('Documents removed')
    expect(bar().getAttribute('aria-valuenow')).toBe('4')
    f.answer(job({ done: 5, status: 'done', message: 'Removed' }))
    await flush(1000)
    expect(screen.getByText(/Removed 5 documents and 120 chunks of paypal\. Removed/)).toBeTruthy()
  })

  it('switches every other remove button off while a removal runs and on again after it', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    await startRemoval()
    closeDialog()
    expect(chip('docs').disabled).toBe(true)
    expect(chip('docs').title).toMatch(/removal is running/)
    expect(chip('paypal').disabled).toBe(true)
    f.answer(job({ status: 'done', done: 5 }))
    await flush(1000)
    expect(chip('docs').disabled).toBe(false)
  })

  it('shows a failed job in the indicator with the reason, reloads, and runs again from the dialog', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    const reload = await startRemoval()
    closeDialog()
    f.answer(job({ status: 'failed', done: 2, error: 'Chroma is not reachable' }))
    await flush(1000)
    expect(screen.getByRole('alert').textContent).toContain('Chroma is not reachable')
    expect(reload).toHaveBeenCalled() // part of it is gone
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy()
    closeDialog()
    expect(screen.getByRole('alert').textContent).toContain('Chroma is not reachable') // still unresolved
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('tells in the indicator when the backend no longer knows the job', async () => {
    const f = backend({ jobs: [job({ done: 1 })] })
    await startRemoval()
    closeDialog()
    f.answer(404)
    await flush(1000)
    expect(screen.getByRole('alert').textContent).toMatch(/Run it again/)
  })

  it('says so in the indicator when it cannot read the progress, and keeps trying', async () => {
    const f = backend({ jobs: [job({ done: 2 })] })
    await startRemoval()
    closeDialog()
    const ok = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await flush(1000)
    expect(screen.getByText(/2 of 5 documents\. queued\. Could not read the progress \(The backend is not reachable\.\)\. Trying again\./)).toBeTruthy()
    vi.stubGlobal('fetch', ok)
    f.answer(job({ done: 4 }))
    await flush(1000)
    expect(screen.getByText('4 of 5 documents. queued')).toBeTruthy()
  })

  it('drops a removal that was only previewed when the dialog is closed: no indicator, nothing disabled', async () => {
    const f = backend({})
    render(<RemovalHarness reload={vi.fn()} />)
    fireEvent.click(chip('paypal'))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await flush(10_000)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(chip('docs').disabled).toBe(false)
    expect(f.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('shows a refused start in the indicator when the dialog was closed while it was starting', async () => {
    let refuse!: (r: Response) => void
    backend({ start: new Promise<Response>((resolve) => { refuse = resolve }) })
    render(<RemovalHarness reload={vi.fn()} />)
    fireEvent.click(chip('paypal'))
    await flush()
    fireEvent.change(screen.getByLabelText(/Type paypal to confirm/), { target: { value: 'paypal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove everything' }))
    await flush()
    expect(screen.getByText('Starting the removal...')).toBeTruthy()
    closeDialog()
    expect(screen.getByText(/Starting the removal of paypal/)).toBeTruthy()
    expect(chip('docs').disabled).toBe(true)
    refuse(reply({ detail: 'The counts changed since the preview' }, 409))
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('The counts changed since the preview')
    expect(chip('docs').disabled).toBe(false)
  })
})
