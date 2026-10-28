import './scroll-list.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RowActions } from '../actions/ActionLink'

export interface ScrollListProps {
  label: string
  /** how many more rows a click on the footer button adds (omit when everything is shown) */
  moreCount?: number
  onMore?: () => void
  busy?: boolean
  /** box height in px; the box scrolls inside it so the page never jumps */
  height?: number
  /** treat height as a maximum, so a short list stays short */
  fit?: boolean
  /** change this to scroll the box back to the top (new filter, new search) */
  resetKey?: unknown
  /** your own table or list markup (use this OR `rows`) */
  children?: ReactNode
}

export interface ListColumn<T> {
  key: string
  header: ReactNode
  cell: (row: T) => ReactNode
  /** static column width, e.g. 120 or '30%' */
  width?: number | string
  className?: string
}

/** Data-driven mode: pass `rows` and `columns` and ScrollList draws the table, the paging and the actions column. */
export interface ScrollListTableProps<T> extends Omit<ScrollListProps, 'children' | 'moreCount' | 'onMore'> {
  rows: T[]
  columns: ListColumn<T>[]
  rowKey: (row: T) => string | number
  /** optional last column; return ActionLink / DeleteLink elements */
  actions?: (row: T) => ReactNode
  /** header of the actions column, default "Actions" */
  actionsHeader?: ReactNode
  /** records shown before "Show N more" (default: all rows, no paging) */
  page?: number
  /** static table width in px; wider than the box scrolls sideways */
  tableWidth?: number
  /** table caption shown above the header */
  caption?: ReactNode
  /** with `page`: a list that fits on one page is a plain table, no scroll box */
  plainWhenShort?: boolean
}

function isTable<T>(p: ScrollListProps | ScrollListTableProps<T>): p is ScrollListTableProps<T> {
  return 'rows' in p
}

/** The "Latest entries" look: a fixed-height box with its own scroll, sticky table header and a sticky "Show N more" footer. */
export function ScrollList<T>(props: ScrollListTableProps<T>): ReactNode
export function ScrollList(props: ScrollListProps): ReactNode
export function ScrollList<T>(props: ScrollListProps | ScrollListTableProps<T>) {
  if (isTable(props)) return <TableList {...props} />
  return <Box {...props}>{props.children}</Box>
}

function Box({ label, moreCount = 0, onMore, busy, height = 420, fit, resetKey, children }: ScrollListProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.scrollTo({ top: 0 }) }, [resetKey])
  return (
    <div className="dc-scrollbox" ref={ref} style={fit ? { maxHeight: height } : { height }} aria-busy={!!busy} tabIndex={0} role="region" aria-label={label}>
      {children}
      {moreCount > 0 && onMore && (
        <div className="dc-scrollbox__more"><button type="button" className="dc-btn dc-btn--sm" disabled={busy} onClick={onMore}>Show {moreCount} more</button></div>
      )}
    </div>
  )
}

function TableList<T>({ rows, columns, rowKey, actions, actionsHeader = 'Actions', page, tableWidth, caption, plainWhenShort, resetKey, ...box }: ScrollListTableProps<T>) {
  const { shown, moreCount, more } = useShown(rows.length, page ?? Math.max(rows.length, 1), resetKey)
  const visible = page ? rows.slice(0, shown) : rows
  const table = (
      <table className="dc-table" style={tableWidth ? { width: tableWidth, minWidth: tableWidth } : undefined}>
        {caption}
        <colgroup>
          {columns.map((c) => <col key={c.key} style={c.width !== undefined ? { width: c.width } : undefined} />)}
          {actions && <col />}
        </colgroup>
        <thead><tr>
          {columns.map((c) => <th key={c.key} scope="col" className={c.className}>{c.header}</th>)}
          {actions && <th scope="col">{actionsHeader}</th>}
        </tr></thead>
        <tbody>
          {visible.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => <td key={c.key} className={c.className}>{c.cell(r)}</td>)}
              {actions && <td><RowActions>{actions(r)}</RowActions></td>}
            </tr>
          ))}
        </tbody>
      </table>
  )
  if (plainWhenShort && page && rows.length <= page) return <div className="dc-table-wrap">{table}</div>
  return <Box {...box} resetKey={resetKey} moreCount={page ? moreCount : 0} onMore={more}>{table}</Box>
}

/** Client-side paging for a list already in memory. `resetKey` puts it back to the first page. */
export function useShown(total: number, page: number, resetKey?: unknown) {
  const [shown, setShown] = useState(page)
  useEffect(() => { setShown(page) }, [resetKey, page])
  return {
    shown: Math.min(shown, total),
    moreCount: Math.min(page, Math.max(0, total - shown)),
    more: () => setShown((n) => n + page),
  }
}
