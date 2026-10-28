import { describe, expect, it } from 'vitest'
import { applySuggestion, chipsOf, filterTerm, pushRecent, removeChip, SAVED_QUERIES, suggest, summarize, summaryLine, toggleTerm, valueText, type SuggestContext } from './query-ui'
import { tryParse, type QueryEntry } from './query-lang'

const ctx: SuggestContext = {
  fields: [
    { name: 'ms', count: 120, numeric: true, values: [{ value: '434', count: 3 }] },
    { name: 'session', count: 90, values: [{ value: 'eval-7', count: 40 }, { value: 'real-check-5750', count: 20 }] },
    { name: 'stage', count: 60, values: [{ value: 'loading', count: 30 }, { value: 'chunking', count: 30 }] },
    { name: 'tool', count: 30, values: [{ value: 'search_knowledge_base', count: 30 }] },
  ],
  areas: ['agent', 'api', 'ingest'],
  recent: ['level:error'],
  examples: SAVED_QUERIES,
}
const labels = (text: string, caret = text.length) => suggest(text, caret, ctx).map((s) => s.label)

describe('suggestions', () => {
  it('offers recent queries and saved examples in an empty box', () => {
    const out = suggest('', 0, ctx)
    expect(out[0]).toMatchObject({ kind: 'recent', label: 'level:error' })
    expect(out.some((s) => s.kind === 'example' && s.label === 'level:error time>-1h' && s.detail === 'errors last hour')).toBe(true)
  })
  it('suggests field names after typing, known fields included', () => {
    expect(labels('se')).toEqual(['session'])
    expect(labels('st')).toContain('stage')
    expect(labels('l')).toEqual(expect.arrayContaining(['level', 'line']))
  })
  it('suggests operators once a field is typed in full', () => {
    const out = labels('ms')
    expect(out.slice(0, 7)).toEqual(['ms:', 'ms=', 'ms!=', 'ms>', 'ms>=', 'ms<', 'ms<='])
  })
  it('suggests values for built-ins and from /fields', () => {
    expect(labels('level:')).toEqual(['debug', 'info', 'warn', 'error'])
    expect(labels('level:w')).toEqual(['warn'])
    expect(labels('session:ev')).toEqual(['eval-7'])
    expect(labels('area:')).toEqual(['agent', 'api', 'ingest'])
    expect(labels('time:')).toContain('today')
  })
  it('applies a suggestion in place, with the caret after it', () => {
    const text = 'level:error ses'
    const s = suggest(text, text.length, ctx)[0]
    expect(applySuggestion(text, s)).toEqual({ text: 'level:error session:', caret: 'level:error session:'.length })
    const v = suggest('stage:ch', 8, ctx)[0]
    expect(applySuggestion('stage:ch', v).text).toBe('stage:chunking ')
  })
  it('quotes values that need it and replaces a whole query with a saved one', () => {
    const quoted = suggest('x:', 2, { ...ctx, fields: [{ name: 'x', count: 1, values: [{ value: 'a b', count: 1 }] }] })[0]
    expect(applySuggestion('x:', quoted).text).toBe('x:"a b" ')
    const ex = suggest('', 0, ctx).find((s) => s.kind === 'example')!
    expect(applySuggestion('', ex).text).toBe(ex.insert)
  })
  it('keeps a leading minus out of the replaced word and stays silent inside quotes', () => {
    const s = suggest('-lev', 4, ctx)[0]
    expect(applySuggestion('-lev', s).text).toBe('-level:')
    expect(labels('"some ph')).toEqual([])
  })
  it('offers keywords after a space', () => {
    expect(labels('level:error ')).toEqual(expect.arrayContaining(['OR', 'AND', 'NOT']))
  })
  it('every saved example is a valid query', () => {
    for (const e of SAVED_QUERIES) expect(tryParse(e.q).error, e.q).toBeUndefined()
  })
})

describe('chips', () => {
  it('one chip per top-level filter, described', () => {
    const chips = chipsOf('level:error -area:guards ms>1000 "a phrase" timeout')
    expect(chips.map((c) => c.raw)).toEqual(['level:error', '-area:guards', 'ms>1000', '"a phrase"', 'timeout'])
    expect(chips[1]).toMatchObject({ negated: true, field: 'area', op: ':', value: 'guards', kind: 'field' })
    expect(chips[3]).toMatchObject({ kind: 'text', value: '"a phrase"' })
  })
  it('an OR query gives one chip per branch, joined by OR', () => {
    const chips = chipsOf('level:error OR level:warn')
    expect(chips.map((c) => [c.raw, c.join])).toEqual([['level:error', undefined], ['level:warn', 'OR']])
  })
  it('a group stays one chip; a syntax error gives none', () => {
    expect(chipsOf('(a OR b) c').map((c) => [c.kind, c.raw])).toEqual([['group', '(a OR b)'], ['text', 'c']])
    expect(chipsOf('level:error OR')).toEqual([])
  })
  it('removing a chip cuts its text and the OR next to it', () => {
    const text = 'level:error ms>1000 foo'
    expect(removeChip(text, chipsOf(text)[1])).toBe('level:error foo')
    expect(removeChip(text, chipsOf(text)[0])).toBe('ms>1000 foo')
    const or = 'a OR b OR c'
    expect(removeChip(or, chipsOf(or)[1])).toBe('a OR c')
    expect(removeChip(or, chipsOf(or)[0])).toBe('b OR c')
    expect(removeChip('only', chipsOf('only')[0])).toBe('')
  })
})

describe('filter terms', () => {
  it('quotes only when needed', () => {
    expect(valueText('eval-7')).toBe('eval-7')
    expect(valueText('a b')).toBe('"a b"')
    expect(valueText('50*')).toBe('"50*"')
    expect(valueText('say "x"')).toBe('"say \\"x\\""')
    expect(filterTerm('error', 'Cls: x', true)).toBe('-error:"Cls: x"')
  })
  it('a clicked value is AND-ed on, and clicking it again takes it off', () => {
    expect(toggleTerm('', 'level:error')).toBe('level:error')
    expect(toggleTerm('ms>5', 'level:error')).toBe('ms>5 level:error')
    expect(toggleTerm('ms>5 level:error', 'level:error')).toBe('ms>5')
  })
  it('keeps an OR query intact when a filter is added', () => {
    const next = toggleTerm('a OR b', 'level:error')
    expect(next).toBe('(a OR b) level:error')
    expect(tryParse(next).ast?.t).toBe('and')
  })
  it('keeps the last 8 distinct recent queries, newest first', () => {
    let r: string[] = []
    for (let i = 0; i < 10; i++) r = pushRecent(r, `q${i}`)
    r = pushRecent(r, 'q5')
    expect(r).toHaveLength(8)
    expect(r[0]).toBe('q5')
    expect(r.filter((x) => x === 'q5')).toHaveLength(1)
    expect(pushRecent(r, '  ')).toBe(r)
  })
})

describe('summary line', () => {
  const e = (line: number, level: string, ms?: string): QueryEntry => ({ line, time: '2026-10-25T10:00:00.000Z', level, area: 'agent', message: 'x', fields: ms ? { ms } : {} })
  it('counts matches, errors, warnings, fastest and slowest', () => {
    const s = summarize([e(1, 'INFO', '20'), e(2, 'ERROR', '56687'), e(3, 'WARN'), e(4, 'ERROR', '1')])
    expect(s).toMatchObject({ total: 4, errors: 2, warns: 1 })
    expect(s.ms).toMatchObject({ min: 1, max: 56687, min_line: 4, max_line: 2 })
    expect(summaryLine(s)).toBe('4 entries match · 2 errors · 1 warning · fastest 1 ms, slowest 56,687 ms')
  })
  it('handles one entry, no errors, no ms, and nothing', () => {
    expect(summaryLine(summarize([e(1, 'INFO')]))).toBe('1 entry matches · no errors')
    expect(summaryLine(summarize([e(1, 'INFO', '20')]))).toBe('1 entry matches · no errors · 20 ms')
    expect(summaryLine(summarize([]))).toBe('No entries match')
  })
})
