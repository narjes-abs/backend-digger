import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { revealTarget } from './ui-actions'

/** Minimal DOM: one element appears (or never does) after a delay; MutationObserver fires when it is added. */
function setup(appearAfterMs: number | null) {
  const el = { classList: { add: vi.fn(), remove: vi.fn() }, scrollIntoView: vi.fn(), closest: () => null }
  let present = false
  let observer: (() => void) | undefined
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0))
  vi.stubGlobal('MutationObserver', class { constructor(cb: () => void) { observer = cb } observe() {} disconnect() { observer = undefined } })
  vi.stubGlobal('window', { setTimeout, matchMedia: () => ({ matches: false }) })
  vi.stubGlobal('document', { body: {}, querySelectorAll: (sel: string) => (present && sel.startsWith('[data-assist-id') ? [el] : []) })
  if (appearAfterMs !== null) setTimeout(() => { present = true; observer?.() }, appearAfterMs)
  return el
}

describe('revealTarget waits for the element', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('finds an element that appears after the page loads its data, then scrolls and pulses', async () => {
    const el = setup(2500)
    const p = revealTarget('eval-tile-faithfulness', { highlight: true })
    await vi.advanceTimersByTimeAsync(3000)
    expect(await p).toBe(true)
    expect(el.scrollIntoView).toHaveBeenCalled()
    expect(el.classList.add).toHaveBeenCalledWith('da-highlight')
  })
  it('gives up after about 4 s when it never appears', async () => {
    const el = setup(null)
    const p = revealTarget('eval-tile-faithfulness', { highlight: true })
    await vi.advanceTimersByTimeAsync(4500)
    expect(await p).toBe(false)
    expect(el.scrollIntoView).not.toHaveBeenCalled()
  })
})
