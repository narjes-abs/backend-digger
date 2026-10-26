import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AssistantFab, isShortcut } from './AssistantFab'
import { AssistantPanel } from './AssistantPanel'
import { usePageContextValue } from './page-context'
import { useAssistantChat } from './useAssistantChat'
import type { ActionOutcome } from './useAssistantChat'
import { splitRoute, targetRoute } from './assistant-logic'
import type { UiAction } from './assistant-logic'
import { revealTarget } from './ui-actions'
import './assistant.css'

const PHONE = '(max-width: 760px)'
const GAP = 12

/**
 * Keeps the button above the sticky "unsaved changes" bar: any element with data-assistant-lift pushes the
 * assistant up by the space it takes at the bottom of the window.
 */
function useLift(): number {
  const [lift, setLift] = useState(0)
  useEffect(() => {
    let frame = 0
    const measure = () => {
      frame = 0
      const bars = document.querySelectorAll('[data-assistant-lift]')
      let px = 0
      bars.forEach((el) => {
        const r = el.getBoundingClientRect()
        if (r.height > 0 && r.top < window.innerHeight) px = Math.max(px, Math.round(window.innerHeight - r.top))
      })
      setLift((old) => (old === px ? old : px))
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    const mo = new MutationObserver(schedule)
    mo.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    schedule()
    return () => {
      mo.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  return lift
}

/** Floating developer assistant: button + panel. Rendered once, inside the console (so only on /dev pages). */
export function Assistant() {
  const [open, setOpen] = useState(false)
  const page = usePageContextValue()
  const navigate = useNavigate()
  const routeRef = useRef(page.snapshot.route)
  const route = page.snapshot.route
  useEffect(() => { routeRef.current = route }, [route])

  /** ui_action from the backend: open the page, then point at the element. */
  const runAction = useCallback(async (a: UiAction): Promise<ActionOutcome> => {
    const before = routeRef.current
    const moved = !!a.route && a.route !== before
    if (a.route && moved) navigate(a.route)
    if (window.matchMedia?.(PHONE).matches) setOpen(false) // the phone sheet would cover what is being shown
    const found = a.target ? await revealTarget(a.target, { highlight: a.action === 'highlight' }) : true
    return { found, undo: moved ? () => navigate(before) : undefined }
  }, [navigate])
  const chat = useAssistantChat(runAction)
  const lift = useLift()
  const fab = useRef<HTMLButtonElement>(null)
  const changed = chat.lastSentKey !== null && chat.lastSentKey !== page.key
  const active = chat.messages.length > 0
  const finished = chat.messages.filter((m) => m.role === 'assistant' && m.turn && (m.turn.done || m.turn.error)).length
  const [seen, setSeen] = useState(0)
  useEffect(() => { if (open) setSeen(finished) }, [open, finished])
  const unread = open ? 0 : Math.max(0, finished - seen)

  const toggle = useCallback(() => setOpen((o) => !o), [])
  const minimise = useCallback(() => {
    setOpen(false)
    requestAnimationFrame(() => fab.current?.focus())
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (isShortcut(e)) { e.preventDefault(); toggle() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle])

  /** A clicked element name in an answer: open its page if it is elsewhere, then scroll to it and pulse it. */
  function reveal(id: string) {
    const route = targetRoute(id)
    if (route && splitRoute(route).path !== splitRoute(routeRef.current).path) navigate(route)
    if (window.matchMedia?.(PHONE).matches) setOpen(false)
    void revealTarget(id, { highlight: true })
  }

  function go(href: string) {
    navigate(href)
    if (window.matchMedia?.(PHONE).matches) setOpen(false) // the phone sheet covers the page
  }

  return (
    <div className="da-root" style={{ ['--da-lift' as string]: `${lift ? lift + GAP : 0}px` }} data-open={open}>
      <AssistantFab ref={fab} open={open} active={active} unread={unread} onToggle={toggle} />
      <AssistantPanel open={open} chat={chat} page={page.snapshot} pageKey={page.key} changed={changed} onMinimise={minimise} onNavigate={go} onReveal={reveal} />
    </div>
  )
}
