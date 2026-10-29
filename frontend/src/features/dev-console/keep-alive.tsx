import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode, RefObject } from 'react'
import { Route, Routes, UNSAFE_NavigationContext } from 'react-router-dom'
import type { Location } from 'react-router-dom'

/**
 * Keep-alive for the console modules: a module mounts on its first visit and then stays mounted (hidden) while another
 * tab is shown, so forms, filters, selections and in-flight work survive a tab switch. A browser reload still resets.
 */

/** true while the module is the one on screen; pollers and timers of a hidden module should stop when it is false. */
const ModuleActiveContext = createContext(true)

export const ModuleActiveProvider = ModuleActiveContext.Provider

export function useModuleActive(): boolean {
  return useContext(ModuleActiveContext)
}

/** Runs `onActivate` each time the module comes back on screen (not on the first show), e.g. to reload data that went stale. */
export function useOnActivate(onActivate: () => void): void {
  const active = useModuleActive()
  const was = useRef(active)
  const cb = useRef(onActivate)
  useLayoutEffect(() => { cb.current = onActivate })
  useEffect(() => {
    if (active && !was.current) cb.current()
    was.current = active
  }, [active])
}

interface RouteLike { id: string; route: string }

/** Module whose page is at `pathname` (`/dev/<route>/...`), if any. `logs/raw/<area>` is its own page, not the Logs module. */
export function moduleIdAt(pathname: string, modules: RouteLike[]): string | undefined {
  const [, dev, first, second] = pathname.split('/')
  if (dev !== 'dev') return undefined
  if (first === 'logs' && second === 'raw') return undefined
  return modules.find((m) => m.route === first)?.id
}

/** The last location each visited module was shown at (it keeps seeing it while hidden) and the module on screen now. */
export function useKeepAlive(location: Location, modules: RouteLike[]) {
  const activeId = moduleIdAt(location.pathname, modules)
  const [seen, setSeen] = useState<Record<string, Location>>({})
  const key = (l?: Location) => (l ? l.pathname + l.search + l.hash : '')
  if (activeId && key(seen[activeId]) !== key(location)) {
    setSeen({ ...seen, [activeId]: location }) // derived during render: the layer below already shows the module on this visit
  }
  const locations = activeId ? { ...seen, [activeId]: location } : seen
  return { activeId, locations, reset: () => setSeen({}) }
}

/** Where the rail sends the user for a module: back to where they left it (its tab, selection and filters in the URL). */
export function railTarget(route: string, id: string, locations: Record<string, Location>): string {
  const l = locations[id]
  return l ? l.pathname + l.search + l.hash : `/dev/${route}`
}

/** One scroll container shared by all modules: remember each module's scroll position and put it back on return. */
export function useScrollMemory(ref: RefObject<HTMLElement | null>, key: string): { onScroll: () => void } {
  const saved = useRef<Record<string, number>>({})
  const current = useRef(key)
  useLayoutEffect(() => {
    current.current = key
    if (ref.current) ref.current.scrollTop = saved.current[key] ?? 0
  }, [ref, key])
  return { onScroll: () => { if (ref.current) saved.current[current.current] = ref.current.scrollTop } }
}

/** A hidden module must not move the address bar (an effect of it that rewrites ?params would yank the user to its tab). */
function NavigationGate({ active, children }: { active: boolean; children: ReactNode }) {
  const nav = useContext(UNSAFE_NavigationContext)
  const live = useRef(active)
  useLayoutEffect(() => { live.current = active })
  const gated = useMemo(() => {
    const n = nav.navigator
    return {
      ...nav,
      navigator: {
        ...n,
        push: (...a: Parameters<typeof n.push>) => { if (live.current) n.push(...a) },
        replace: (...a: Parameters<typeof n.replace>) => { if (live.current) n.replace(...a) },
        go: (d: number) => { if (live.current) n.go(d) },
      },
    }
  }, [nav])
  return <UNSAFE_NavigationContext.Provider value={gated}>{children}</UNSAFE_NavigationContext.Provider>
}

export interface KeepAliveModule extends RouteLike { component: ComponentType }

/** Every visited module, mounted at its own route with the location it was last shown at; only the active one is visible. */
export function KeepAliveModules({ modules, locations, activeId }: { modules: KeepAliveModule[]; locations: Record<string, Location>; activeId: string | undefined }) {
  return (
    <>
      {modules.filter((m) => locations[m.id]).map((m) => {
        const Module = m.component
        const active = m.id === activeId
        return (
          <div key={m.id} className="dc-keep" hidden={!active} data-module={m.id}>
            <ModuleActiveProvider value={active}>
              <NavigationGate active={active}>
                <Routes location={locations[m.id]}>
                  <Route path={`${m.route}/*`} element={<Module />} />
                </Routes>
              </NavigationGate>
            </ModuleActiveProvider>
          </div>
        )
      })}
    </>
  )
}
