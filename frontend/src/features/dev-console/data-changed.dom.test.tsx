// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notifyDataChanged, useOnDataChanged } from './data-changed'

afterEach(cleanup)

function Listener({ fn }: { fn: () => void }) {
  useOnDataChanged(fn)
  return null
}

describe('data changed signal', () => {
  it('calls every mounted listener, and none after unmount', () => {
    const a = vi.fn(), b = vi.fn()
    const first = render(<Listener fn={a} />)
    render(<Listener fn={b} />)
    act(() => notifyDataChanged())
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1])
    first.unmount()
    act(() => notifyDataChanged())
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2])
  })
})
