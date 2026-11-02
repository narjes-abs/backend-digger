// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VectorPoint } from '../../../../../api/dev-real'
import { MapDiagram } from './MapDiagram'

const pt = (i: number, source: string): VectorPoint => ({ id: `c${i}`, x: (i % 10) / 10, y: (i % 7) / 10, source, type: null, team: null, status: null, api_key: null, indexed_at: null, snippet: `text ${i}` })
const points = [pt(1, 'paypal/a.json'), pt(2, 'paypal/b.json'), pt(3, 'readme.md')]
const map = { points, duplicates: [], explained: 0.5 }
const dupDocs = [{ docId: 'd2', docName: 'paypal/b.json', dupShare: 0.9, of: 'paypal/a.json', ofId: 'd1', chunks: 1 }]

// jsdom has no canvas: the map then draws nothing, which is enough for these tests
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('MapDiagram in a browser-like DOM', () => {
  it('offers a remove button per folder chip only when the page can remove a source, and reports the folder name', () => {
    const { unmount } = render(<MapDiagram map={map} />)
    expect(screen.queryByRole('button', { name: /^Remove (paypal|top-level files)$/ })).toBeNull()
    unmount()
    const onRemoveSource = vi.fn()
    render(<MapDiagram map={map} onRemoveSource={onRemoveSource} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove paypal' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove top-level files' }))
    expect(onRemoveSource.mock.calls).toEqual([['paypal'], ['top-level files']])
  })
  it('switches the chip remove buttons off, with the reason, while the page says so', () => {
    const onRemoveSource = vi.fn()
    render(<MapDiagram map={map} onRemoveSource={onRemoveSource} removeSourceDisabled="A removal is running." />)
    const b = screen.getByRole('button', { name: 'Remove paypal' }) as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('A removal is running.')
    fireEvent.click(b)
    expect(onRemoveSource).not.toHaveBeenCalled()
  })
  it('selects the chunk of a ?focus= link, tells the page nothing, and offers the remove button for its duplicate document', () => {
    const onSelectUser = vi.fn()
    const onRemove = vi.fn()
    render(<MapDiagram map={map} focus="c2" dupDocs={dupDocs} onRemoveDuplicate={onRemove} onSelectUser={onSelectUser} />)
    expect(screen.getByText('c2', { selector: '.ds-detail__title, h3, h2, strong, span' })).toBeTruthy()
    expect(screen.getByText('text 2')).toBeTruthy()
    expect(onSelectUser).not.toHaveBeenCalled() // a link is not a user click
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove duplicate paypal/b.json' })[0])
    expect(onRemove).toHaveBeenCalledWith(dupDocs[0])
  })
  it('keeps the page running a fresh-dot clock only while there are fresh ids', () => {
    vi.useFakeTimers()
    const spy = vi.spyOn(window, 'setInterval')
    const { rerender } = render(<MapDiagram map={map} />)
    expect(spy).not.toHaveBeenCalled()
    rerender(<MapDiagram map={map} freshIds={new Set(['c1'])} />)
    expect(spy).toHaveBeenCalledTimes(1)
    const clear = vi.spyOn(window, 'clearInterval')
    act(() => { vi.advanceTimersByTime(200) })
    rerender(<MapDiagram map={map} freshIds={new Set()} />)
    expect(clear).toHaveBeenCalled()
  })
  it('shows the flagged chunk rule in the detail panel and a message with a reset link when every chip is off', () => {
    const only = { points: [{ ...pt(1, 'a/x.json'), chunk_index: 4 }, { ...pt(2, 'a/x.json'), chunk_index: 5 }], duplicates: [], explained: 0.5 }
    render(<MapDiagram map={only} focus="c1" flags={[{ file: 'a/x.json', chunk_index: 4, rule: 'long_base64', excerpt: 'QUJD' }]} />)
    expect(screen.getByTestId('chunk-flag').textContent).toContain('long_base64')
    expect(screen.queryByText(/Nothing to show/)).toBeNull() // chunk 5 is healthy and stays visible
    fireEvent.click(screen.getByRole('switch', { name: /hide healthy/i }))
    fireEvent.click(screen.getByRole('button', { name: /^flagged \(1\)/ }))
    expect(screen.getByText(/Nothing to show: healthy chunks are hidden/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(screen.queryByText(/Nothing to show/)).toBeNull()
  })
  describe('flagged chunks (held out of the index, stand-in dot)', () => {
    const only = { points: [pt(1, 'a/x.json')], duplicates: [], explained: 0.5 }
    const flags = [
      { file: 'gone/y.json', chunk_index: 2, rule: 'long_base64', excerpt: 'QUJD' },
      { file: 'a/b/c/x.json', chunk_index: 9, rule: 'instruction_override', excerpt: 'ignore previous' },
    ]
    it('counts every current flag in the chip (also files not on the map), shows a short note and the panel sorted by rule', () => {
      render(<MapDiagram map={only} flags={flags} />)
      expect(screen.getByRole('button', { name: /^flagged \(2\)/ })).toBeTruthy()
      expect(screen.getByText('2 flagged chunks are held out of the index, see the flagged list.')).toBeTruthy()
      expect(screen.queryByText(/no dot on this map/)).toBeNull()
      expect(screen.getByText('Flagged chunks (2)')).toBeTruthy()
      const rows = screen.getByTestId('flagged-panel').querySelectorAll('tbody tr')
      expect(rows[0].textContent).toContain('instruction override')
      expect(rows[1].textContent).toContain('long base64')
    })
    it('a row shows its detail without selecting a dot; the flagged chip off hides the panel but no dots', () => {
      const onSelectUser = vi.fn()
      render(<MapDiagram map={only} flags={flags} onSelectUser={onSelectUser} />)
      fireEvent.click(screen.getByLabelText('Show flagged chunk 9 of a/b/c/x.json'))
      expect(screen.getByTestId('flag-excerpt').textContent).toBe('ignore previous')
      expect(screen.getByText('Held out of the index by the safety scan. Its amber dot is a stand-in beside a neighbour chunk of the same file.')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /^flagged \(2\)/ }))
      expect(screen.queryByTestId('flagged-panel')).toBeNull()
      expect(screen.getByLabelText(/Chunk map: 1 points/)).toBeTruthy()
    })
    it('shows no note, panel or count when nothing is flagged', () => {
      render(<MapDiagram map={only} flags={[]} />)
      expect(screen.queryByTestId('flagged-panel')).toBeNull()
      expect(screen.queryByRole('note')).toBeNull()
      expect(screen.getByRole('button', { name: /^flagged \(0\)/ })).toBeTruthy()
    })
  })
  it('shows the job box inside the duplicate list, drops removed rows and says why the actions are off', () => {
    const progress = <p role="status">Running 3 - 1 done, 2 left</p>
    const { rerender } = render(<MapDiagram map={map} dupDocs={dupDocs} busy busyReason="A duplicates job is running." progress={progress} removedDocIds={new Set()} />)
    expect(screen.getByText(/^Duplicates \(/)).toBeTruthy()
    expect(screen.getByText('Running 3 - 1 done, 2 left')).toBeTruthy()
    expect((screen.getAllByText('Remove duplicate').find((el) => el.closest('.md-dups')) as HTMLButtonElement).title).toBe('A duplicates job is running.')
    rerender(<MapDiagram map={map} dupDocs={dupDocs} progress={progress} removedDocIds={new Set(['d2'])} />)
    expect(screen.queryAllByText('Remove duplicate').filter((el) => el.closest('.md-dups'))).toHaveLength(0) // the removed document's row is gone
    expect(screen.getByText('Running 3 - 1 done, 2 left')).toBeTruthy() // the box stays although the list is empty
  })
})
