import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import type { PageSnapshot } from '../../../api/assistant-types'
import { buildSnapshot, MAX_TARGETS, snapshotKey } from './snapshot'

export interface PageInput {
  /** tab id as in the address (?tab=...); '' when the module has no tabs */
  tab: string
  /** what the page is called, e.g. "Evaluation: Compare (A/B)" */
  title: string
  /** a small summary of what is on screen: a few fields, no full tables (trimmed to fit 4 KB) */
  context: Record<string, unknown>
}

interface Registered extends PageInput { owner: string }

interface PageContextValue {
  /** latest snapshot, already within 4 KB */
  snapshot: PageSnapshot
  /** changes when module, tab or the registered summary changes */
  key: string
  register: (owner: string, input: PageInput) => void
  release: (owner: string) => void
}

const Ctx = createContext<PageContextValue | null>(null)

/** The module id is the first segment after /dev (module ids and routes are the same). */
export function moduleFromPath(pathname: string): string {
  return /^\/dev\/([^/]+)/.exec(pathname)?.[1] ?? 'overview'
}

/** ids of the elements with data-assist-id that are on the page now (document order, capped). */
function useVisibleTargets(): string[] {
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    let timer = 0
    const scan = () => {
      timer = 0
      const next = [...new Set([...document.querySelectorAll('[data-assist-id]')].filter((e) => !e.closest('[hidden]')).map((e) => e.getAttribute('data-assist-id') ?? '').filter(Boolean))].slice(0, MAX_TARGETS)
      setIds((old) => (old.length === next.length && old.every((x, i) => x === next[i]) ? old : next))
    }
    const schedule = () => { if (!timer) timer = window.setTimeout(scan, 250) }
    const mo = new MutationObserver(schedule)
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-assist-id', 'hidden'] })
    schedule()
    return () => { mo.disconnect(); if (timer) clearTimeout(timer) }
  }, [])
  return ids
}

export function PageContextProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const [registered, setRegistered] = useState<Registered | null>(null)
  const lastJson = useRef('')
  const targets = useVisibleTargets()

  const register = useCallback((owner: string, input: PageInput) => {
    const json = JSON.stringify([owner, input])
    if (json === lastJson.current) return
    lastJson.current = json
    setRegistered({ owner, ...input })
  }, [])
  const release = useCallback((owner: string) => {
    setRegistered((r) => {
      if (r?.owner !== owner) return r
      lastJson.current = ''
      return null
    })
  }, [])

  const module = moduleFromPath(location.pathname)
  const route = location.pathname + location.search
  const value = useMemo<PageContextValue>(() => {
    const base: PageSnapshot = {
      route,
      module,
      tab: registered?.tab ?? '',
      title: registered?.title ?? module,
      context: registered?.context ?? {},
    }
    // the key ignores `targets`: scrolling or opening a card must not look like a page change
    const key = snapshotKey(base)
    const snapshot = buildSnapshot(base, undefined, { targets })
    return { snapshot, key, register, release }
  }, [route, module, registered, targets, register, release])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function usePageContextValue(): PageContextValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('usePageContextValue must be used inside <PageContextProvider>')
  return v
}

/**
 * A module tells the assistant what is on screen. Call it once per visible page/tab (pass null while this part is not the active one); the last mounted caller wins and
 * the registration is removed on unmount. Objects may be rebuilt on every render: only a changed value re-registers.
 */
export function usePageContext(input: PageInput | null): void {
  const owner = useId()
  const v = useContext(Ctx)
  const register = v?.register
  const release = v?.release
  const json = JSON.stringify(input)
  useEffect(() => {
    if (json === 'null') return release?.(owner)
    register?.(owner, JSON.parse(json) as PageInput)
  }, [register, release, owner, json])
  useEffect(() => () => release?.(owner), [release, owner])
}
