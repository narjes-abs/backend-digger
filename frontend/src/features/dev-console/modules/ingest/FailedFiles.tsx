import { useCallback, useEffect, useMemo, useState } from 'react'
import { failedFileUrl, getIngestFailed } from '../../../../api/dev-real'
import { useBackendStatus } from '../../useBackendStatus'
import type { IngestFailed } from '../../../../api/dev-real'
import { formatDateTime } from '../../../../api/dev-logic'
import { actionLinkClass, BarChart, MetricRow, MetricTile, RowActions, RunLabel, ScrollList, useShown } from '../../../../design-system'
import { BackendOffline, RawLogLink } from '../../components'
import { errorLineLog } from './logrefs'
import { emptyText, failedInRange } from './ingest-range'
import type { TimeRange } from './ingest-range'
import { countByCode, failedRows, failureTotals, groupByFile } from './failed-logic'
import type { FailedFileGroup, FailedRow } from './failed-logic'

/** "Failed and flagged files": summary, then a table; the original and the JSON reports open from the real API. */
export function FailedFilesCard({ range = 'all' }: { range?: TimeRange }) {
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
        : <Body data={data} range={range} details={details} onDetails={() => setDetails((v) => !v)} />}
    </div>
  )
}

function Body({ data: all, range, details, onDetails }: { data: IngestFailed; range: TimeRange; details: boolean; onDetails: () => void }) {
  const data = useMemo(() => failedInRange(all, range, Date.now()), [all, range])
  const rows = failedRows(data)
  const groups = groupByFile(rows)
  const { shown, moreCount, more } = useShown(groups.length, 20, groups.length)
  if (rows.length === 0) return <p className="dc-empty">{emptyText(range, 'Nothing failed or flagged. Every file in the last runs went through.')}</p>
  const codes = countByCode(rows)
  const totals = failureTotals(data)
  return (
    <>
      <MetricRow className="ingest-failed-kpis">
        <MetricTile label="Files failing" value={totals.files} />
        <MetricTile label="Failures total" value={totals.failures} />
        <MetricTile label="Flagged chunks" value={data.flags.length} />
        <MetricTile label="Most common code" value={codes[0].code} valueClassName="ingest-failed-code" hint={`${codes[0].count} of ${rows.length}`} />
      </MetricRow>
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
        <pre className="dc-code ingest-failed-json" tabIndex={0}>{JSON.stringify(data, null, 2)}</pre>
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
      <td><RunLabel run_id={row.run} run_name={row.run_name} source={row.source} phase={row.phase} areas={['ingest']} /></td>
      <td>{row.stage === '-' ? '\u2013' : row.stage}</td>
      <td><span className={`dc-tag ${row.kind === 'flag' ? 'dc-tag--warn' : 'dc-tag--bad'}`}>{row.code}</span></td>
      <td className="ingest-failed-msg">{row.message}</td>
      <td>{formatDateTime(row.at)}</td>
      <td>
        <RowActions>
          {row.logLine !== null && <RawLogLink log={errorLineLog({ name: row.file, log_line: row.logLine })} className={actionLinkClass()}>Open error line</RawLogLink>}
          {links.map(([label, path]) => path && <a key={label} className={actionLinkClass()} href={failedFileUrl(path)} target="_blank" rel="noopener noreferrer" aria-label={`${label}: ${row.file}`}>{label}</a>)}
          {!row.original && !row.errorJson && !row.flaggedJson && <span className="dc-faint">no files kept</span>}
        </RowActions>
      </td>
    </tr>
  )
}
