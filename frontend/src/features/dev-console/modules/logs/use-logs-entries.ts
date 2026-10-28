import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { LogRange, LogStats, RealLogArea } from '../../../../api/dev-real'
import { INITIAL_ENTRIES, PAGE, addressUpdate, createDebouncer, entriesReducer, loadEntries } from './entries-logic'
import { SAVED_QUERIES, tryParse, type FieldInfo, type SuggestContext } from './query'
import { loadRecent, pushRecent, saveRecent } from './recent'
import type { LogsSource } from './source'

type SetParam = (k: string, v: string) => void

/**
 * The entries list of the Logs page: the search text (instant in the box, written to the address after a short pause),
 * the entries fetched for the address, the suggestion context and the search history.
 */
export function useLogsEntries({ source, area, q, all, setParam }: { source: LogsSource; area: RealLogArea; q: string; all: boolean; setParam: SetParam }) {
  const [draft, setDraft] = useState(q)
  const [list, dispatch] = useReducer(entriesReducer, INITIAL_ENTRIES)
  const [tick, setTick] = useState(0)
  const [fields, setFields] = useState<FieldInfo[]>([])
  const [recent, setRecent] = useState(loadRecent)
  const syntax = useMemo(() => tryParse(q).error, [q])

  // the pause fires later than the render that started it: it reads the latest address and setter
  const latest = useRef({ q, setParam, draft })
  useEffect(() => { latest.current = { q, setParam, draft } })
  const pause = useState(() => createDebouncer((v: string) => {
    const next = addressUpdate(v, latest.current.q)
    if (next !== undefined) latest.current.setParam('q', next)
  }))[0]
  useEffect(() => () => pause.cancel(), [pause])
  useEffect(() => { setDraft(q); pause.cancel() }, [q, pause]) // a run picked above fills the search box

  const edit = useCallback((next: string | ((d: string) => string)) => {
    const v = typeof next === 'function' ? next(latest.current.draft) : next
    latest.current.draft = v
    setDraft(v)
    pause.push(v)
  }, [pause])

  useEffect(() => {
    let cancelled = false
    source.fields(area, 'all').then((f) => { if (!cancelled) setFields(f.fields) }, () => { if (!cancelled) setFields([]) })
    return () => { cancelled = true }
  }, [source, area])

  const invalid = !!syntax
  useEffect(() => {
    if (invalid) return // the search box says what is wrong; do not send a query the server would refuse
    let cancelled = false
    loadEntries(source, { area, q, all }, 0, dispatch, () => cancelled)
    return () => { cancelled = true }
  }, [source, area, q, all, tick, invalid])

  const more = () => loadEntries(source, { area, q, all }, list.rows.length, dispatch)
  const retry = () => setTick((t) => t + 1)
  const commit = (v: string) => {
    const next = pushRecent(recent, v)
    setRecent(next)
    saveRecent(next)
  }
  const ctx = useMemo<SuggestContext>(() => ({ fields, areas: source.areas, recent, examples: SAVED_QUERIES }), [fields, source.areas, recent])

  return { ...list, draft, edit, syntax, ctx, commit, more, retry, tick, pageSize: PAGE }
}

/** The stats behind the fold and links: those of the entries matching the search when there is one, else the whole area's. */
export function useMatchingStats(source: LogsSource, whole: LogStats, range: LogRange, q: string): LogStats {
  const [matching, setMatching] = useState<LogStats>()
  const valid = !!q.trim() && !tryParse(q).error
  useEffect(() => {
    if (!valid) { setMatching(undefined); return }
    let cancelled = false
    source.stats(whole.area, range, q).then((s) => { if (!cancelled) setMatching(s) }, () => { if (!cancelled) setMatching(undefined) })
    return () => { cancelled = true }
  }, [source, whole.area, range, q, valid])
  return valid && matching ? matching : whole
}
