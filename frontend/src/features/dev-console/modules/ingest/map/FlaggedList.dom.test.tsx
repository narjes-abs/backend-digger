// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FlaggedList } from './FlaggedList'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(cleanup)
const flags = [
  { file: 'a.json', chunk_index: 1, rule: 'long_base64', excerpt: 'x' },
  { file: 'b.json', chunk_index: 2, rule: 'long_base64', excerpt: 'y' },
]

describe('FlaggedList actions', () => {
  it('Select all ticks every flagged row, and Release asks first and then acts on all of them', async () => {
    const onAct = vi.fn().mockResolvedValue(undefined)
    render(<FlaggedList flags={flags} onSelect={() => undefined} onAct={onAct} />)
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByRole('button', { name: 'Release selected (2)' }))
    expect(onAct).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Release' }))
    await waitFor(() => expect(onAct).toHaveBeenCalledTimes(1))
    expect(onAct.mock.calls[0][0]).toBe('release')
    expect(onAct.mock.calls[0][1]).toHaveLength(2)
  })
  it('a row Delete acts on that row only; nothing is enabled while busy', async () => {
    const onAct = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(<FlaggedList flags={flags} onSelect={() => undefined} onAct={onAct} />)
    fireEvent.click(screen.getByLabelText('Delete flagged chunk 2 of b.json'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onAct).toHaveBeenCalledWith('delete', [flags[1]]))
    rerender(<FlaggedList flags={flags} onSelect={() => undefined} onAct={onAct} busy />)
    expect((screen.getByLabelText('Release flagged chunk 1 of a.json') as HTMLButtonElement).disabled).toBe(true)
  })
})
