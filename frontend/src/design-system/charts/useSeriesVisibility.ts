import { useState } from 'react'

/** Show/hide and hover state shared by a chart and its legend: ids that are hidden, the series under the pointer, and the legend's All / None. */
export function useSeriesVisibility() {
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [hot, setHot] = useState<string | null>(null)
  const toggle = (id: string) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n })
  /** show every series (or only `ids`: the rest keep their state) */
  const showAll = (ids?: string[]) => setHidden((h) => (ids ? new Set([...h].filter((x) => !ids.includes(x))) : new Set()))
  const hideAll = (ids: string[]) => setHidden((h) => new Set([...h, ...ids]))
  return { hidden, hot, setHot, toggle, showAll, hideAll }
}
