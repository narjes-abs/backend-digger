import './modules/logs/rawlog.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { isRealLogArea, type LogRawLine, type RealLogArea } from '../../api/dev-real'
import { RunLabel } from '../../design-system'
import { BackendOffline } from './components/BackendOffline'
import { ModulePage } from './components/ModulePage'
import { RAW_PAGE, rawWindowStart, tailStart } from './modules/logs/logic'
import { useLogsSource, type LogsSource } from './modules/logs/source'

interface Window { lines: LogRawLine[]; total: number; target?: number }

async function firstWindow(source: LogsSource, area: RealLogArea, line: number | undefined, from?: string, to?: string): Promise<Window> {
  if (line) {
    const head = await source.raw(area, { from: 1, to: 1 })
    const page = await source.raw(area, { from: rawWindowStart(line, head.total) })
    return { lines: page.lines, total: page.total, target: line }
  }
  if (from || to) {
    const page = await source.raw(area, { fromTime: from, toTime: to })
    return { lines: page.lines, total: page.total, target: page.lines[0]?.n }
  }
  const head = await source.raw(area, { from: 1, to: 1 })
  const page = await source.raw(area, { from: tailStart(head.total) })
  return { lines: page.lines, total: page.total }
}

const timeOf = (l: LogRawLine) => (l.level ? Date.parse(l.text.slice(0, 24)) : NaN)

/** /dev/logs/raw/:area?line=<n>&from=<iso>&to=<iso>  (or #L<n>): numbered lines (2000 at a time), scrolls to and highlights the target. */
export function RawLogViewer() {
  const { area } = useParams()
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const { source, status, recheck } = useLogsSource()
  const valid = isRealLogArea(area)
  const [win, setWin] = useState<Window>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const hashLine = /^#L(\d+)$/.exec(hash)?.[1]
  const lineParam = Number(params.get('line') ?? hashLine ?? '') || undefined
  const from = params.get('from') ?? undefined
  const to = params.get('to') ?? undefined

  useEffect(() => {
    if (!source || !valid) return
    let cancelled = false
    setWin(undefined)
    setError(undefined)
    firstWindow(source, area, lineParam, from, to).then(
      (w) => { if (!cancelled) setWin(w) },
      (e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)) },
    )
    return () => { cancelled = true }
  }, [source, valid, area, lineParam, from, to])

  const lines = useMemo(() => win?.lines ?? [], [win])
  const first = lines[0]?.n ?? 1
  const last = lines[lines.length - 1]?.n ?? 0
  const total = win?.total ?? 0
  const target = win?.target

  const load = useCallback(async (dir: 'earlier' | 'later') => {
    if (!source || !valid || !win) return
    setBusy(true)
    try {
      const page = dir === 'earlier'
        ? await source.raw(area, { from: Math.max(1, first - RAW_PAGE), to: first - 1 })
        : await source.raw(area, { from: last + 1 })
      setWin((w) => w && { ...w, total: page.total, lines: dir === 'earlier' ? [...page.lines, ...w.lines] : [...w.lines, ...page.lines] })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [source, valid, win, area, first, last])

  const inRange = useMemo(() => {
    if (!from && !to) return new Set<number>()
    const a = from ? Date.parse(from) : -Infinity
    const b = to ? Date.parse(to) : Infinity
    return new Set(lines.filter((l) => timeOf(l) >= a && timeOf(l) <= b).map((l) => l.n))
  }, [lines, from, to])

  // scroll to the target once per opened window, not after "load earlier" prepends lines
  const targetRef = useRef<HTMLDivElement>(null)
  const scrolledFor = useRef<Window | undefined>(undefined)
  useEffect(() => {
    if (win && scrolledFor.current !== win && targetRef.current) {
      scrolledFor.current = win
      targetRef.current.scrollIntoView({ block: 'center' })
    }
  }, [win, lines.length])

  function plainBlob(): string {
    const u = URL.createObjectURL(new Blob([lines.map((l) => l.text).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }))
    setTimeout(() => URL.revokeObjectURL(u), 60_000)
    return u
  }
  function openPlain() {
    window.open(source?.urls && valid ? source.urls.plain(area, first) : plainBlob(), '_blank', 'noopener')
  }
  function download() {
    const a = document.createElement('a')
    a.href = source?.urls && valid ? source.urls.download(area) : plainBlob()
    a.download = `${area}.log`
    a.click()
  }

  if (!valid) {
    return (
      <ModulePage title="Raw log">
        <div className="dc-card dc-error" role="alert">Unknown log area. Choose one of ingest, retrieval, agent, api, guards, eval in <Link to="/dev/logs" className="dc-link">Logs</Link>.</div>
      </ModulePage>
    )
  }
  return (
    <ModulePage
      stickyHead
      title={`${area}.log`}
      subtitle={win ? `${total} lines${target ? `, showing line ${target}` : ''}, loaded ${first} to ${last}${from || to ? `, time range ${from ?? '...'} to ${to ?? '...'}` : ''}` : ''}
      actions={
        <>
          <Link to="/dev/logs" className="dc-btn dc-btn--sm">Back to Logs</Link>
          <button type="button" className="dc-btn dc-btn--sm" disabled={!lines.length} onClick={openPlain}>Open plain file</button>
          <button type="button" className="dc-btn dc-btn--sm" disabled={!lines.length} onClick={download}>Download</button>
        </>
      }
    >
      {status === 'offline' && <BackendOffline onRetry={recheck} />}
      {!win && !error && <div className="dc-card dc-empty" role="status">Loading...</div>}
      {error && <div className="dc-card dc-error" role="alert">Could not load the log: {error}</div>}
      {win && lines.length === 0 && <div className="dc-card dc-empty">This log has no lines yet.</div>}
      {lines.length > 0 && (
        <>
          {first > 1 && <div className="rawlog-more"><button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={() => void load('earlier')}>Load earlier lines (1 to {first - 1} not shown)</button></div>}
          <div className="dc-rawlog" role="region" aria-label={`${area} log lines`}>
            {lines.map((l) => (
              <div
                key={l.n}
                id={`L${l.n}`}
                ref={l.n === target ? targetRef : undefined}
                className={`dc-rawlog__line${l.n === target ? ' is-target' : ''}${inRange.has(l.n) ? ' is-range' : ''}${l.level === 'ERROR' ? ' is-error' : l.level === 'WARN' ? ' is-warn' : ''}`}
              >
                <a className="dc-rawlog__no" href={`#L${l.n}`} aria-label={`Line ${l.n}`}>{l.n}</a>
                <span className="dc-rawlog__run"><RunLabel run_id={l.run_id} run_name={l.run_name} source={l.source} phase={l.phase} areas={l.run_id ? [area] : []} /></span>
                <code>{l.text}</code>
              </div>
            ))}
          </div>
          {last < total && <div className="rawlog-more"><button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={() => void load('later')}>Load later lines ({last + 1} to {total} not shown)</button></div>}
        </>
      )}
    </ModulePage>
  )
}
