// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScatterMap } from './ScatterMap'
import { SwatchList } from './SwatchList'

// jsdom has no canvas: the map then draws nothing, which is enough for the legend
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
afterEach(cleanup)

const items = [{ id: 'paypal', label: 'paypal', tone: 1 as const, meta: '2', action: { label: 'Remove paypal', onClick: () => undefined } }, { id: 'docs', label: 'docs', tone: 2 as const, meta: '1' }]

describe('SwatchList chip action', () => {
  it('clicking the action calls it and does not toggle the chip', () => {
    const onToggle = vi.fn(), onClick = vi.fn()
    render(<SwatchList label="Sources" selected={new Set()} onToggle={onToggle} items={[{ ...items[0], action: { label: 'Remove paypal', onClick } }, items[1]]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove paypal' }))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^paypal/ }))
    expect(onToggle).toHaveBeenCalledWith('paypal')
  })
  it('a disabled action is switched off, says why in its title, and cannot be clicked', () => {
    const onClick = vi.fn()
    render(<SwatchList label="Sources" selected={new Set()} onToggle={() => undefined} items={[{ ...items[0], action: { label: 'Remove paypal', onClick, disabled: 'A removal is running.' } }]} />)
    const b = screen.getByRole('button', { name: 'Remove paypal' }) as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('A removal is running.')
    fireEvent.click(b)
    expect(onClick).not.toHaveBeenCalled()
  })
  it('an item without an action has no extra button', () => {
    render(<SwatchList label="Sources" selected={new Set()} onToggle={() => undefined} items={[items[1]]} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })
})

describe('ScatterMap onRemoveGroup', () => {
  const groups = [{ id: 'paypal', label: 'paypal', tone: 'muted' as const, colour: 'var(--chart-1)' }, { id: 'top-level files', label: 'top-level files', tone: 'muted' as const, colour: 'var(--chart-2)' }]
  const points = [{ id: 'a', x: 0.1, y: 0.1, group: 'paypal', snippet: '' }, { id: 'b', x: 0.5, y: 0.5, group: 'top-level files', snippet: '' }]
  const map = (extra: object) => <ScatterMap points={points} groups={groups} label="Map" options={{ scaleDots: true, colourByGroup: true, legend: true, zoomControls: false, labels: false }} {...extra} />

  it('shows a remove control per legend chip only when the prop is given, and keeps the chip counts', () => {
    const { unmount } = render(map({}))
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    unmount()
    const onRemoveGroup = vi.fn()
    render(map({ onRemoveGroup }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove paypal' }))
    expect(onRemoveGroup).toHaveBeenCalledWith('paypal', 'paypal')
    expect(screen.getByRole('button', { name: 'Remove top-level files' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^paypal.*1/ })).toBeTruthy()
    expect(screen.getByText('Click a source to show only that one.')).toBeTruthy()
  })
  it('removeGroupDisabled switches every remove button off', () => {
    const onRemoveGroup = vi.fn()
    render(map({ onRemoveGroup, removeGroupDisabled: 'Wait.' }))
    const b = screen.getByRole('button', { name: 'Remove paypal' }) as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Remove top-level files' }) as HTMLButtonElement).title).toBe('Wait.')
    fireEvent.click(b)
    expect(onRemoveGroup).not.toHaveBeenCalled()
  })
})
