import { useCallback, useEffect, useState } from 'react'
import { failedFileUrl, getIngestFailed, useBackendStatus } from '../../../../api/dev-real'
import type { IngestFailed } from '../../../../api/dev-real'
import { formatDateTime } from '../../../../api/dev-logic'
import { BarChart } from '../../../../components/charts'
import { BackendOffline, ScrollList, useShown } from '../../components'
import { countByCode, failedRows, failureTotals, groupByFile } from './failed-logic'
import type { FailedFileGroup, FailedRow } from './failed-logic'

/** "Failed and flagged files": summary, then a table; the original and the JSON reports open from the real API. */
export function FailedFilesCard() {
  const { status, recheck } = useBackendStatus()
  const [data, setData] = useState<IngestFailed>()
  const [error, setError] = useState('')
  const [details, setDetails] = useState(false)

  const load = useCallback(() => {
    getIngestFailed().then(setData, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => { if (status === 'online') load() }, [status, load])

  return (
    <div className="dc-card">
      <div className="dc-card__head"><h2 className="dc-card__title" id="ingest-h-failed">Failed and flagged files</h2></div>
      {status === 'offline' ? <BackendOffline onRetry={recheck} />
        : error ? <p className="dc-error" role="alert">Could not load: {error} <button type="button" className="dc-btn dc-btn--sm" onClick={() => { setError(''); load() }}>Retry</button></p>
        : !data ? <p className="dc-empty" role="status">Loading...</p>
        : <Body data={data} details={details} onDetails={() => setDetails((v) => !v)} />}
    </div>
  )
}

function Body({ data, details, onDetails }: { data: IngestFailed; details: boolean; onDetails: () => void }) {
  const rows = failedRows(data)
  const groups = groupByFile(rows)
  const { shown, moreCount, more } = useShown(groups.length, 20, groups.length)
  if (rows.length === 0) return <p className="dc-empty">Nothing failed or flagged. Every file in the last runs went through.</p>
  const codes = countByCode(rows)
  const totals = failureTotals(data)
  return (
    <>
      <div className="dc-kpis ingest-failed-kpis">
        <div className="dc-kpi"><div className="dc-kpi__label">Files failing</div><div className="dc-kpi__value">{totals.files}</div></div>
        <div className="dc-kpi"><div className="dc-kpi__label">Failures total</div><div className="dc-kpi__value">{totals.failures}</div></div>
        <div className="dc-kpi"><div className="dc-kpi__label">Flagged chunks</div><div className="dc-kpi__value">{data.flags.length}</div></div>
        <div className="dc-kpi"><div className="dc-kpi__label">Most common code</div><div className="dc-kpi__value ingest-failed-code">{codes[0].code}</div><div className="dc-kpi__hint">{codes[0].count} of {rows.length}</div></div>
      </div>
      <BarChart orientation="horizontal" title="Failed and flagged by error code" desc="Number of failed files and flagged chunks per code"
        data={codes.map((c) => ({ label: c.code, value: c.count, tone: 'bad' as const }))} />
      <ScrollList label="Failed and flagged files" height={320} resetKey={groups.length} moreCount={moreCount} onMore={more}>
        <table className="dc-table">
          <thead><tr><th scope="col">File</th><th scope="col">Run</th><th scope="col">Stage</th><th scope="col">Code</th><th scope="col">Message</th><th scope="col">Time</th><th scope="col">Open</th></tr></thead>
          <tbody>{groups.slice(0, shown).map((g) => <Group key={g.file} group={g} />)}</tbody>
        </table>
      </ScrollList>
      <p><button type="button" className="dc-btn dc-btn--sm" aria-expanded={details} onClick={onDetails}>{details ? 'Hide details' : 'Show details'}</button></p>
      {details && (
        <pre className="ingest-failed-json" tabIndex={0}>{JSON.stringify(data, null, 2)}</pre>
      )}
    </>
  )
}

function Group({ group }: { group: FailedFileGroup }) {
  const [open, setOpen] = useState(false)
  const verb = group.latest.kind === 'flag' ? 'flagged' : 'failed'
  return (
    <>
      <Row row={group.latest} note={`${verb} in ${group.runs} ${group.runs === 1 ? 'run' : 'runs'}`}
        toggle={group.earlier.length > 0 ? { open, onClick: () => setOpen((v) => !v), count: group.earlier.length } : undefined} />
      {open && group.earlier.map((r) => <Row key={r.key} row={r} earlier />)}
    </>
  )
}

function Row({ row, note, toggle, earlier }: { row: FailedRow; note?: string; earlier?: boolean; toggle?: { open: boolean; onClick: () => void; count: number } }) {
  const links: Array<[string, string | undefined]> = [['Open original', row.original], ['Open error.json', row.errorJson], ['Open flagged.json', row.flaggedJson]]
  return (
    <tr className={earlier ? 'ingest-failed-earlier' : undefined}>
      <td><span className="ingest-name">{row.file}</span><span className="ingest-sub">{note ?? 'earlier run'}{!note && ` (${row.kind === 'flag' ? 'flagged chunk' : 'failed file'})`}</span>
        {toggle && <button type="button" className="dc-btn dc-btn--ghost dc-btn--sm" aria-expanded={toggle.open} onClick={toggle.onClick}>{toggle.open ? 'Hide earlier runs' : `Show earlier runs (${toggle.count})`}</button>}</td>
      <td className="ingest-failed-mono">{row.run}</td>
      <td>{row.stage === '-' ? '\u2013' : row.stage}</td>
      <td><span className={`dc-tag ${row.kind === 'flag' ? 'dc-tag--warn' : 'dc-tag--bad'}`}>{row.code}</span></td>
      <td className="ingest-failed-msg">{row.message}</td>
      <td>{formatDateTime(row.at)}</td>
      <td>
        <div className="ingest-actions">
          {links.map(([label, path]) => path && <a key={label} className="dc-btn dc-btn--sm" href={failedFileUrl(path)} target="_blank" rel="noopener noreferrer" aria-label={`${label}: ${row.file}`}>{label}</a>)}
          {!row.original && !row.errorJson && !row.flaggedJson && <span className="dc-faint">no files kept</span>}
        </div>
      </td>
    </tr>
  )
}
