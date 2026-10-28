/** Pure parts of the Logs entries list: the paused edit, the list state, and one page fetch. The hook in use-logs-entries.ts wires them to React. */
import type { LogEntriesPage, LogEntryRow, LogSummary, RealLogArea } from '../../../../api/dev-real'
import type { EntriesQuery, LogsSource } from './source'

export const PAGE = 40

// ---------------------------------------------------------------- paused edit

export interface Debouncer<T> {
  /** (Re)starts the wait; only the last value pushed in a burst reaches `fire`. */
  push(v: T): void
  /** Drops the value that is waiting, if any. */
  cancel(): void
}

export function createDebouncer<T>(fire: (v: T) => void, ms = 300): Debouncer<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => { clearTimeout(timer); timer = undefined }
  return { push: (v) => { cancel(); timer = setTimeout(() => { timer = undefined; fire(v) }, ms) }, cancel }
}

/** The address follows the search box only when the paused text differs from what it already holds. */
export function addressUpdate(paused: string, inAddress: string): string | undefined {
  return paused !== inAddress ? paused : undefined
}

// ---------------------------------------------------------------- list state

export interface EntriesState {
  rows: LogEntryRow[]
  total: number
  summary?: LogSummary
  busy: boolean
  error?: string
}

export const INITIAL_ENTRIES: EntriesState = { rows: [], total: 0, busy: true }

export type EntriesAction =
  | { type: 'start' }
  | { type: 'first'; page: LogEntriesPage }
  | { type: 'more'; page: LogEntriesPage }
  | { type: 'failed'; message: string }

/** A first page replaces the rows and clears an old error; a later page appends. Rows stay while the next load runs. */
export function entriesReducer(s: EntriesState, a: EntriesAction): EntriesState {
  switch (a.type) {
    case 'start': return { ...s, busy: true }
    case 'first': return { rows: a.page.entries, total: a.page.total, summary: a.page.summary, error: undefined, busy: false }
    case 'more': return { ...s, rows: [...s.rows, ...a.page.entries], total: a.page.total, summary: a.page.summary, busy: false }
    case 'failed': return { ...s, error: a.message, busy: false }
  }
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// ---------------------------------------------------------------- fetching

export interface EntriesScope { area: RealLogArea; q: string; all: boolean }

/** One page of the entries: every area at once when `all`, else the one area. */
export function fetchPage(source: LogsSource, scope: EntriesScope, offset: number): Promise<LogEntriesPage> {
  const query: EntriesQuery = { q: scope.q, limit: PAGE, offset }
  return scope.all ? source.search(query) : source.entries(scope.area, query)
}

/** Starts a load and reports it through `dispatch`; results after `isCancelled()` turns true are dropped. */
export function loadEntries(
  source: LogsSource, scope: EntriesScope, offset: number, dispatch: (a: EntriesAction) => void, isCancelled: () => boolean = () => false,
): void {
  dispatch({ type: 'start' })
  fetchPage(source, scope, offset).then(
    (page) => { if (!isCancelled()) dispatch({ type: offset === 0 ? 'first' : 'more', page }) },
    (e: unknown) => { if (!isCancelled()) dispatch({ type: 'failed', message: errorText(e) }) },
  )
}
