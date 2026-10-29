/** Browser side of `ui_action`: find the element by data-assist-id, scroll to it and pulse an outline. */

const HIGHLIGHT_CLASS = 'da-highlight'
export const HIGHLIGHT_MS = 4000
/** How long to wait for an element after a navigation (the page loads its data asynchronously). */
export const WAIT_MS = 4000
let clearTimer = 0

export function findTarget(id: string): HTMLElement | null {
  // a kept-alive module that is hidden may carry the same id: only what is on screen counts
  return [...document.querySelectorAll<HTMLElement>(`[data-assist-id="${CSS.escape(id)}"]`)].find((e) => !e.closest('[hidden]')) ?? null
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

export function clearHighlight() {
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0 }
  document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach((e) => e.classList.remove(HIGHLIGHT_CLASS))
}

/** Waits up to `waitMs` (default 4 s) for the element, polling and watching the DOM for it to be added (a page that just opened may still be loading data), then scrolls to it and, if asked, highlights it for ~4 s. Resolves false when it never shows up. */
export function revealTarget(id: string, opts: { highlight: boolean; waitMs?: number }): Promise<boolean> {
  const deadline = Date.now() + (opts.waitMs ?? WAIT_MS)
  return new Promise((resolve) => {
    let observer: MutationObserver | undefined
    let poll = 0
    let done = false
    const finish = (found: boolean) => {
      if (done) return
      done = true
      observer?.disconnect()
      clearTimeout(poll)
      resolve(found)
    }
    const attempt = () => {
      if (done) return
      const el = findTarget(id)
      if (el) {
        clearHighlight()
        if (typeof HTMLDetailsElement !== 'undefined' && el instanceof HTMLDetailsElement) el.open = true
        el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' })
        if (opts.highlight) {
          el.classList.add(HIGHLIGHT_CLASS)
          clearTimer = window.setTimeout(clearHighlight, HIGHLIGHT_MS)
        }
        finish(true)
      } else if (Date.now() >= deadline) finish(false)
      else poll = window.setTimeout(attempt, 120)
    }
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => { if (findTarget(id)) attempt() })
      observer.observe(document.body, { childList: true, subtree: true })
    }
    // one frame so a route change has rendered
    requestAnimationFrame(attempt)
  })
}
