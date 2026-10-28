/** What the Logs page keeps in the address bar (`area`, `range`, `q`, `all`), as plain functions. */
import { isRealLogArea, type LogRange, type LogStats, type RealLogArea } from '../../../../api/dev-real'

/** Parameters carried over when another area is picked: the search and the range stay. */
const CARRIED = ['range', 'q', 'all']

/** `v` set, or removed when empty; a new object, the input is not touched. */
export function withParam(params: URLSearchParams, k: string, v: string): URLSearchParams {
  const next = new URLSearchParams(params)
  if (v) next.set(k, v)
  else next.delete(k)
  return next
}

export function rangeOf(params: URLSearchParams): LogRange {
  const r = params.get('range')
  return r === '7d' || r === '30d' ? r : '24h'
}

/** The default range is not written, so the plain address stays short. */
export function withRange(params: URLSearchParams, r: LogRange): URLSearchParams {
  return withParam(params, 'range', r === '24h' ? '' : r)
}

export const queryOf = (params: URLSearchParams): string => params.get('q') ?? ''
export const allAreasOf = (params: URLSearchParams): boolean => params.get('all') === '1'

/** Area opened first: the one with most errors, else the first. */
export function defaultArea(all: LogStats[]): RealLogArea | undefined {
  const worst = [...all].sort((a, b) => b.counts.ERROR - a.counts.ERROR)[0]
  return worst && worst.counts.ERROR > 0 ? worst.area : all[0]?.area
}

/** The area in the address when the source offers it, else the busiest one. */
export function areaOf(params: URLSearchParams, areas: RealLogArea[], all: LogStats[]): RealLogArea {
  const raw = params.get('area') ?? undefined
  return isRealLogArea(raw) && areas.includes(raw) ? raw : defaultArea(all) ?? areas[0]
}

export function withArea(params: URLSearchParams, area: RealLogArea): URLSearchParams {
  const next = new URLSearchParams()
  next.set('area', area)
  for (const k of CARRIED) if (params.get(k)) next.set(k, params.get(k) as string)
  return next
}
