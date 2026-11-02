// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backend, flush, job, mockDialogElement, preview, RemovalHarness, reply } from './removal-test-kit'

beforeEach(() => { vi.useFakeTimers(); mockDialogElement() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const setup = () => {
  const reload = vi.fn()
  render(<RemovalHarness reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Remove paypal' }))
  return reload
}
const typeName = (v: string) => fireEvent.change(screen.getByLabelText(/Type paypal to confirm/), { target: { value: v } })
const removeButton = () => screen.getByRole('button', { name: 'Remove everything' }) as HTMLButtonElement

describe('RemoveSourceDialog', () => {
  it('shows what goes, locks confirm until the name is typed, then follows the job to done and tells the page', async () => {
    const f = backend({ previews: [preview({ testset_questions: 3 })], jobs: [job(), job({ done: 2, message: 'Deleting documents' }), job({ done: 5, status: 'done', message: 'Removed' })] })
    const reload = setup()
    expect(screen.getByText('Checking what would be removed...')).toBeTruthy()
    await flush()
    for (const t of ['5 documents', '120 chunks', '118 keyword index rows', '2 flags', '1 error record', '5 raw original files', '1 quarantine folder', '2 run records']) expect(screen.getByText(t)).toBeTruthy()
    expect(screen.getByText(/This cannot be undone/)).toBeTruthy()
    expect(screen.getByText(/3 test questions in the evaluation test sets name this source/)).toBeTruthy()
    expect(removeButton().disabled).toBe(true)
    typeName('paypa')
    expect(removeButton().disabled).toBe(true)
    typeName('paypal')
    expect(removeButton().disabled).toBe(false)

    fireEvent.click(removeButton())
    await flush()
    const post = f.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(post[1]!.body as string)).toEqual({ name: 'paypal', confirm_name: 'paypal', expected: { documents: 5, chunks: 120 } })
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0')
    expect(screen.getByText(/0 of 5\. queued/)).toBeTruthy()
    expect(reload).not.toHaveBeenCalled()

    await flush(1000)
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('2')
    expect(bar.getAttribute('aria-valuemax')).toBe('5')
    expect(screen.getByText(/2 of 5\. Deleting documents/)).toBeTruthy()
    expect(screen.getByText(/You can close this window/)).toBeTruthy()
    expect(reload).not.toHaveBeenCalled()

    await flush(4000)
    expect(reload).toHaveBeenCalled() // the page reloads while it runs and when it is done
    expect(screen.getByText(/Removed 5 documents and 120 chunks of paypal\. Removed/)).toBeTruthy()
    const reloads = reload.mock.calls.length
    await flush(10_000)
    expect(reload).toHaveBeenCalledTimes(reloads) // nothing more once it is done
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull() // a finished removal that was read in the dialog is not shown again
  })

  it('refreshes the page every 5 seconds while the job runs and not before', async () => {
    backend({ jobs: [job({ done: 1 })] })
    const reload = setup()
    await flush()
    fireEvent.change(screen.getByLabelText(/Type paypal to confirm/), { target: { value: 'paypal' } })
    fireEvent.click(removeButton())
    await flush()
    await flush(4900)
    expect(reload).not.toHaveBeenCalled()
    await flush(200)
    expect(reload).toHaveBeenCalledTimes(1)
    await flush(5000)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('shows a failed job readably and runs again from a fresh preview, asking for the name again', async () => {
    const f = backend({ previews: [preview(), preview({ documents: 2, chunks: 30 })], jobs: [job({ status: 'failed', done: 3, error: 'Chroma is not reachable' })] })
    const reload = setup()
    await flush()
    typeName('paypal')
    fireEvent.click(removeButton())
    await flush(0)
    await flush(0)
    expect(screen.getByRole('alert').textContent).toContain('Chroma is not reachable')
    expect(reload).toHaveBeenCalledTimes(1) // part of it is gone: reload the lists
    fireEvent.click(screen.getByRole('button', { name: 'Run again' }))
    await flush()
    expect(f.mock.calls.filter(([u]) => String(u).includes('removal-preview'))).toHaveLength(2)
    expect(screen.getByText('2 documents')).toBeTruthy()
    expect((screen.getByLabelText(/Type paypal to confirm/) as HTMLInputElement).value).toBe('')
    expect(removeButton().disabled).toBe(true)
  })

  it('shows the backend text when the start is refused (counts changed)', async () => {
    backend({ start: reply({ detail: 'The counts changed since the preview' }, 409) })
    setup()
    await flush()
    typeName('paypal')
    fireEvent.click(removeButton())
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('The counts changed since the preview')
  })

  it('says to run it again when the backend no longer knows the job', async () => {
    backend({ jobs: [404] })
    setup()
    await flush()
    typeName('paypal')
    fireEvent.click(removeButton())
    await flush()
    await flush()
    expect(screen.getByRole('alert').textContent).toMatch(/Run it again/)
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy()
  })

  it('blocks while files of the source are being indexed: no name field, no removal, a way to check again', async () => {
    const f = backend({ previews: [preview({ blocked: true, indexing: ['paypal/a.json'] }), preview()] })
    setup()
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('paypal/a.json')
    expect(screen.queryByLabelText(/Type paypal to confirm/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove everything' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await flush()
    expect(removeButton()).toBeTruthy()
    expect(f.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('shows the error when there is nothing to remove, and closing never stops anything', async () => {
    backend({})
    vi.stubGlobal('fetch', vi.fn(async () => reply({ detail: 'Nothing found for paypal' }, 404)))
    setup()
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('Nothing found for paypal')
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
