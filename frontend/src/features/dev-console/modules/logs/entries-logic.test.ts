import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogEntriesPage, LogEntryRow } from '../../../../api/dev-real'
import { INITIAL_ENTRIES, PAGE, addressUpdate, createDebouncer, entriesReducer, fetchPage, loadEntries, type EntriesAction } from './entries-logic'
import type { EntriesQuery, LogsSource } from './source'

const row = (line: number): LogEntryRow => ({ line, time: '2026-10-25T10:00:00.000Z', level: 'INFO', area: 'agent', text: 'x', message: 'x', fields: {} }) as LogEntryRow
const page = (lines: number[], total = 100): LogEntriesPage => ({ entries: lines.map(row), total }) as LogEntriesPage

interface Call { kind: 'entries' | 'search'; area?: string; q: EntriesQuery }
function fakeSource(answer: (c: Call) => Promise<LogEntriesPage>) {
  const calls: Call[] = []
  const source = {
    entries: (area: string, q: EntriesQuery) => { const c: Call = { kind: 'entries', area, q }; calls.push(c); return answer(c) },
    search: (q: EntriesQuery) => { const c: Call = { kind: 'search', q }; calls.push(c); return answer(c) },
  } as unknown as LogsSource
  return { source, calls }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('createDebouncer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('fires once with the last value after the pause', () => {
    const fire = vi.fn()
    const d = createDebouncer(fire, 300)
    d.push('a')
    vi.advanceTimersByTime(200)
    d.push('ab')
    vi.advanceTimersByTime(299)
    expect(fire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fire).toHaveBeenCalledExactlyOnceWith('ab')
  })
  it('drops a waiting value on cancel and works again afterwards', () => {
    const fire = vi.fn()
    const d = createDebouncer(fire, 300)
    d.push('a')
    d.cancel()
    vi.advanceTimersByTime(1000)
    expect(fire).not.toHaveBeenCalled()
    d.push('b')
    vi.advanceTimersByTime(300)
    expect(fire).toHaveBeenCalledExactlyOnceWith('b')
  })
})

describe('addressUpdate', () => {
  it('writes only a text that differs from the address', () => {
    expect(addressUpdate('level:error', '')).toBe('level:error')
    expect(addressUpdate('', 'level:error')).toBe('')
    expect(addressUpdate('a', 'a')).toBeUndefined()
  })
})

describe('entriesReducer', () => {
  it('keeps the rows while the next load runs', () => {
    const s = entriesReducer(entriesReducer(INITIAL_ENTRIES, { type: 'first', page: page([1, 2]) }), { type: 'start' })
    expect(s).toMatchObject({ busy: true, total: 100 })
    expect(s.rows).toHaveLength(2)
  })
  it('replaces rows and clears the error on a first page, appends on a later one', () => {
    let s = entriesReducer(INITIAL_ENTRIES, { type: 'failed', message: 'boom' })
    expect(s).toMatchObject({ error: 'boom', busy: false })
    s = entriesReducer(s, { type: 'first', page: page([1, 2]) })
    expect(s.error).toBeUndefined()
    s = entriesReducer(s, { type: 'more', page: page([3], 90) })
    expect(s.rows.map((r) => r.line)).toEqual([1, 2, 3])
    expect(s).toMatchObject({ total: 90, busy: false })
  })
})

describe('fetching', () => {
  it('asks the one area, or every area when "all" is on', async () => {
    const { source, calls } = fakeSource(async () => page([1]))
    await fetchPage(source, { area: 'agent', q: 'level:error', all: false }, 0)
    await fetchPage(source, { area: 'agent', q: 'level:error', all: true }, PAGE)
    expect(calls).toEqual([
      { kind: 'entries', area: 'agent', q: { q: 'level:error', limit: PAGE, offset: 0 } },
      { kind: 'search', q: { q: 'level:error', limit: PAGE, offset: PAGE } },
    ])
  })

  it('reports start, then the first page; a later offset appends', async () => {
    const { source } = fakeSource(async (c) => page(c.q.offset === 0 ? [1, 2] : [3]))
    const seen: EntriesAction[] = []
    loadEntries(source, { area: 'agent', q: '', all: false }, 0, (a) => seen.push(a))
    await flush()
    loadEntries(source, { area: 'agent', q: '', all: false }, 2, (a) => seen.push(a))
    await flush()
    expect(seen.map((a) => a.type)).toEqual(['start', 'first', 'start', 'more'])
  })

  it('reports a failure as text', async () => {
    const { source } = fakeSource(() => Promise.reject(new Error('down')))
    const seen: EntriesAction[] = []
    loadEntries(source, { area: 'api', q: '', all: false }, 0, (a) => seen.push(a))
    await flush()
    expect(seen).toEqual([{ type: 'start' }, { type: 'failed', message: 'down' }])
  })

  it('drops the answer of a load that was cancelled (a newer search took over)', async () => {
    let release!: (p: LogEntriesPage) => void
    const { source } = fakeSource(() => new Promise<LogEntriesPage>((r) => { release = r }))
    const seen: EntriesAction[] = []
    let cancelled = false
    loadEntries(source, { area: 'agent', q: 'a', all: false }, 0, (a) => seen.push(a), () => cancelled)
    cancelled = true
    release(page([1]))
    await flush()
    expect(seen).toEqual([{ type: 'start' }])
  })
})
