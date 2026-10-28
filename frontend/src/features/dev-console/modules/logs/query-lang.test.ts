import { describe, expect, it } from 'vitest'
import cases from './query-cases.json'
import { compileQuery, messageText, parseFields, parseQuery, QueryError, stripSpans, tryParse, type QueryEntry } from './query-lang'

// The same file drives backend/tests/test_logs_query.py: both parsers must agree on every case.
const entries = cases.entries as unknown as QueryEntry[]
const now = new Date(cases.now)

describe('query language, shared examples', () => {
  it.each(cases.parse)('parses $q', ({ q, ast }) => {
    expect(stripSpans(parseQuery(q))).toEqual(ast)
  })
  it.each(cases.errors)('reports $q at position $pos', ({ q, pos, message }) => {
    const err = tryParse(q).error
    expect(err, q).toBeInstanceOf(QueryError)
    expect(err?.pos).toBe(pos)
    expect(err?.detail).toContain(message)
    expect(err?.message).toContain(`position ${pos + 1}`)
  })
  it.each(cases.match)('matches $q', ({ q, lines }) => {
    const pred = compileQuery(parseQuery(q), now)
    expect(entries.filter(pred).map((e) => e.line)).toEqual(lines)
  })
})

describe('source spans', () => {
  it('cover each node in the text, parentheses included', () => {
    const text = 'a  (b OR c) -level:debug'
    const ast = parseQuery(text)
    expect(ast?.t).toBe('and')
    const spans = ast && ast.t === 'and' ? ast.c.map((n) => text.slice(n.s, n.e)) : []
    expect(spans).toEqual(['a', '(b OR c)', '-level:debug'])
  })
  it('never throws anything but QueryError on odd input', () => {
    for (const q of ['"', '(((', ')))', '\\', '-', 'a OR OR b', 'level:', 'ms>>5', 'time:', 'NOT NOT', 'x:"', '(-)']) {
      expect(() => tryParse(q)).not.toThrow()
    }
  })
})

describe('reading entries', () => {
  it('parseFields follows the backend rules', () => {
    expect(parseFields('turn failed session=d error="GraphRecursionError: a \\"b\\""')).toEqual({ session: 'd', error: 'GraphRecursionError: a "b"' })
    expect(messageText('stage done run_id=x ms=1')).toBe('stage done')
    expect(messageText('ms=1')).toBe('ms=1')
  })
})
