import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useModuleActive, useOnActivate } from '../../keep-alive'
import { deleteRun, getRun, getTestset, listRuns } from './eval-api'
import { resolveRunAlias } from './eval-logic'
import type { EvalRun } from './eval-types'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Where `?run=` points: `latest` becomes the id of the newest finished run (null until the runs are loaded, or when none exists). */
export function selectedRun(raw: string | null, runs: EvalRun[] | undefined): string | null {
  if (raw !== 'latest') return raw
  return runs ? resolveRunAlias('latest', runs) ?? null : null
}

export interface PollDeps { fetchRun: (id: string) => Promise<EvalRun>; onRun: (r: EvalRun) => void; onEnded: (r: EvalRun) => void }

/** Fetch a running run until it ends (first look after 600 ms, then every 1.5 s; a failed fetch is tried again). Returns the stop function. */
export function pollRun(id: string, { fetchRun, onRun, onEnded }: PollDeps): () => void {
  let stop = false
  let timer: ReturnType<typeof setTimeout>
  const tick = async () => {
    try {
      const r = await fetchRun(id)
      if (stop) return
      onRun(r)
      if (r.status !== 'running') { onEnded(r); return }
    } catch { /* try again on the next tick */ }
    if (!stop) timer = setTimeout(tick, 1500)
  }
  timer = setTimeout(tick, 600)
  return () => { stop = true; clearTimeout(timer) }
}

/** The run list of the Runs tab: fetching, live polling of the running run, the `?run=` selection and its aliases, delete. */
export function useRunList() {
  const [params, setParams] = useSearchParams()
  const rawSelected = params.get('run')
  const [runs, setRuns] = useState<EvalRun[]>()
  const [error, setError] = useState('')
  const [removeError, setRemoveError] = useState('')
  const [active, setActive] = useState<EvalRun>()
  const [questions, setQuestions] = useState(0)

  const reload = useCallback(() => {
    listRuns().then((r) => { setRuns(r); setError('') }, (e: unknown) => setError(message(e)))
  }, [setRuns, setError])
  useEffect(() => {
    reload()
    getTestset().then((q) => setQuestions(q.length), () => { /* the hint falls back to "empty" */ })
  }, [reload])

  const sorted = useMemo(() => [...(runs ?? [])].sort((a, b) => b.started_at.localeCompare(a.started_at)), [runs])
  const select = useCallback((id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('run', id); else n.delete('run'); return n }, { replace: true }), [setParams])
  const selected = selectedRun(rawSelected, runs)
  // an alias (`run=latest` from the assistant) is written back to the URL as the real id
  useEffect(() => {
    if (rawSelected === 'latest' && runs) select(resolveRunAlias('latest', runs) ?? null)
  }, [rawSelected, runs, select])
  const runningId = active?.status === 'running' ? active.run_id : sorted.find((r) => r.status === 'running')?.run_id

  const shown = useModuleActive()
  useOnActivate(reload)
  useEffect(() => {
    if (!runningId || !shown) return // a hidden tab stops asking; it asks again when it is shown
    return pollRun(runningId, { fetchRun: getRun, onRun: setActive, onEnded: (r) => { reload(); select(r.run_id) } })
  }, [runningId, shown, reload, select])

  const started = (id: string) => {
    setActive({ run_id: id, label: '', started_at: new Date().toISOString(), status: 'running', config: { answerer: 'simple_rag', modes: [], k: 0, groups: [] }, done: 0, total: 0 })
    reload()
  }
  const remove = async (id: string) => {
    try { await deleteRun(id); setRemoveError(''); if (selected === id) select(null); reload() } catch (e) { setRemoveError(message(e)) }
  }
  return { runs, sorted, error, removeError, active, questions, runningId, selected, select, reload, started, remove }
}
