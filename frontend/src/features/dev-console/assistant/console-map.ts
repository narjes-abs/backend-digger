/** The hand-kept map of console modules, tabs and highlightable targets (console-map.json), and lookups in it. */
import consoleMap from './console-map.json'

interface MapTarget { id: string; label: string; description?: string; /** route params needed to see the target (e.g. a run id) */ params?: Record<string, string> }
interface MapTab { id: string; label: string; query: string; route: string; targets: MapTarget[] }
interface MapModule { module: string; label: string; route: string; tabs: MapTab[]; targets: MapTarget[] }
export interface ConsoleMap { modules: MapModule[] }
export const CONSOLE_MAP = consoleMap as ConsoleMap


export function splitRoute(route: string): { path: string; params: URLSearchParams } {
  const [pathAndQuery] = route.split('#')
  const i = pathAndQuery.indexOf('?')
  return { path: i < 0 ? pathAndQuery : pathAndQuery.slice(0, i), params: new URLSearchParams(i < 0 ? '' : pathAndQuery.slice(i + 1)) }
}

export function findMapTarget(id: string, map: ConsoleMap = CONSOLE_MAP): MapTarget | undefined {
  for (const m of map.modules) {
    const hit = m.targets.find((t) => t.id === id) ?? m.tabs.flatMap((t) => t.targets).find((t) => t.id === id)
    if (hit) return hit
  }
  return undefined
}

/** "Evaluation › Compare (A/B)" for an in-app route; undefined when the route is not a console page. */
export function routeLabel(route: string, map: ConsoleMap = CONSOLE_MAP): string | undefined {
  const { path, params } = splitRoute(route)
  const seg = /^\/dev\/([^/]+)/.exec(path)?.[1]
  const mod = map.modules.find((m) => m.module === seg)
  if (!mod) return undefined
  const tab = mod.tabs.find((t) => t.id === params.get('tab'))
  return tab ? `${mod.label} › ${tab.label}` : mod.label
}

/** In-app route to the page that shows a target, with the params it needs ("/dev/evaluation?tab=runs&run=latest"). */
export function targetRoute(id: string, map: ConsoleMap = CONSOLE_MAP): string | undefined {
  for (const m of map.modules) {
    const tab = m.tabs.find((t) => t.targets.some((x) => x.id === id))
    const target = tab ? tab.targets.find((x) => x.id === id) : m.targets.find((x) => x.id === id)
    if (!target) continue
    const { path, params } = splitRoute(tab?.route ?? m.route)
    for (const [k, v] of Object.entries(target.params ?? {})) params.set(k, v)
    const q = params.toString()
    return q ? `${path}?${q}` : path
  }
  return undefined
}
