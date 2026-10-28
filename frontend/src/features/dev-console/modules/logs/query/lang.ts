/**
 * Log filter language: text -> tokens -> AST -> predicate. Mirror of backend/core/logs/query.py: both sides are
 * tested with the same examples in query-cases.json, so change them together. Grammar and examples are in
 * docs/design-dev-console.md section 4.6 and in the help popover of the search box.
 *
 * Unlike the backend, every AST node here also carries its source span (s, e), which the chips use to edit or
 * remove one filter inside the text.
 */

export type Op = ':' | '=' | '!=' | '>' | '>=' | '<' | '<='
export type Node =
  | { t: 'text'; v: string; phrase: boolean; wild: boolean; s: number; e: number }
  | { t: 'field'; f: string; op: Op; v: string; wild: boolean; s: number; e: number }
  | { t: 'not'; c: Node; s: number; e: number }
  | { t: 'and'; c: Node[]; s: number; e: number }
  | { t: 'or'; c: Node[]; s: number; e: number }

/** A query that cannot be parsed. `pos`/`end` are 0-based offsets into the text. */
export class QueryError extends Error {
  detail: string
  pos: number
  end: number
  constructor(detail: string, pos: number, end = pos + 1) {
    super(`${detail} at position ${pos + 1}`)
    this.detail = detail
    this.pos = pos
    this.end = end
  }
}

/** The entry shape the predicate reads (the API's rows have it already). */
export interface QueryEntry { line: number; time: string; level: string; area: string; message: string; fields: Record<string, string> }
export type Predicate = (e: QueryEntry) => boolean

export const LEVEL_RANK: Record<string, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 }
export const BUILTIN_FIELDS = ['level', 'area', 'time', 'line'] as const
const LEVEL_ALIAS: Record<string, string> = { WARNING: 'WARN', CRITICAL: 'ERROR' }
const NUMBER = /^-?\d+(?:\.\d+)?$/
const REL_TIME = /^-(\d+)([smhdw])$/
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }
const STOP = ' \t\r\n()'
const FIELD_AT = /([A-Za-z_][\w.-]*)(>=|<=|!=|:|=|>|<)/y
const TIME_HELP = 'Not a time: use -1h, -30m, -7d, now, today, yesterday or an ISO date such as 2026-10-25'

type Tok =
  | { k: 'LP' | 'RP' | 'NEG'; start: number; end: number }
  | { k: 'OR' | 'AND' | 'NOT' | 'TERM'; start: number; end: number; v: string; phrase: boolean; wild: boolean }
  | { k: 'FIELD'; start: number; end: number; f: string; op: Op; v: string; wild: boolean; opStart: number; vStart: number }

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n'

function readQuoted(text: string, i: number): [string, number] {
  let out = ''
  let j = i + 1
  while (j < text.length) {
    const c = text[j]
    if (c === '\\') {
      if (j + 1 >= text.length) break
      out += text[j + 1]
      j += 2
    } else if (c === '"') return [out, j + 1]
    else { out += c; j += 1 }
  }
  throw new QueryError('Unclosed quote', i, text.length)
}

/** A word up to whitespace or a parenthesis -> [value, hasWildcard, end]. A wildcard value keeps `*`, and `\*` `\\` for literals. */
function readBare(text: string, i: number): [string, boolean, number] {
  const parts: Array<[string, boolean]> = []
  let j = i
  while (j < text.length && !STOP.includes(text[j])) {
    const c = text[j]
    if (c === '\\') {
      if (j + 1 >= text.length) throw new QueryError('Dangling backslash', j)
      parts.push([text[j + 1], false])
      j += 2
    } else { parts.push([c, c === '*']); j += 1 }
  }
  const wild = parts.some(([, w]) => w)
  if (!wild) return [parts.map(([c]) => c).join(''), false, j]
  return [parts.map(([c, w]) => (w ? '*' : c === '*' || c === '\\' ? `\\${c}` : c)).join(''), true, j]
}

function normLevel(v: string): string {
  const up = v.toUpperCase()
  return LEVEL_ALIAS[up] ?? up
}

function checkField(t: Extract<Tok, { k: 'FIELD' }>): void {
  const name = t.f.toLowerCase()
  const compare = t.op === '>' || t.op === '>=' || t.op === '<' || t.op === '<='
  if (name === 'level') {
    if (!t.wild && !(normLevel(t.v) in LEVEL_RANK)) throw new QueryError(`Unknown level '${t.v}' (use debug, info, warn or error)`, t.vStart, t.end)
    if (compare && t.wild) throw new QueryError('A level comparison needs a level name, not a wildcard', t.vStart, t.end)
  } else if (name === 'area') {
    if (compare) throw new QueryError('area only supports :, = and !=', t.opStart, t.vStart)
  } else if (name === 'time') {
    if (t.wild || !timeSpec(t.v)) throw new QueryError(TIME_HELP, t.vStart, t.end)
  } else if (compare && !NUMBER.test(t.v)) throw new QueryError(`'${t.op}' needs a number, got '${t.v}'`, t.vStart, t.end)
  if (name === 'line' && !t.wild && !NUMBER.test(t.v)) throw new QueryError(`'${t.f}' needs a number, got '${t.v}'`, t.vStart, t.end)
}

function fieldToken(text: string, m: RegExpExecArray, start: number): Extract<Tok, { k: 'FIELD' }> {
  const f = m[1]
  const op = m[2] as Op
  const opStart = start + f.length
  const vStart = start + m[0].length
  if (vStart >= text.length || STOP.includes(text[vStart])) throw new QueryError(`Missing value after '${f}${op}'`, opStart, vStart)
  let v: string, wild: boolean, end: number
  if (text[vStart] === '"') { [v, end] = readQuoted(text, vStart); wild = false }
  else [v, wild, end] = readBare(text, vStart)
  const tok = { k: 'FIELD' as const, start, end, f, op, v, wild, opStart, vStart }
  checkField(tok)
  return tok
}

function tokenize(text: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (isSpace(c)) i += 1
    else if (c === '(' || c === ')') { toks.push({ k: c === '(' ? 'LP' : 'RP', start: i, end: i + 1 }); i += 1 }
    else if (c === '"') {
      const [v, end] = readQuoted(text, i)
      toks.push({ k: 'TERM', start: i, end, v, phrase: true, wild: false })
      i = end
    } else if (c === '-') {
      if (i + 1 >= text.length || isSpace(text[i + 1])) throw new QueryError('Nothing to negate', i)
      toks.push({ k: 'NEG', start: i, end: i + 1 })
      i += 1
    } else {
      FIELD_AT.lastIndex = i
      const m = FIELD_AT.exec(text)
      if (m) {
        const tok = fieldToken(text, m, i)
        toks.push(tok)
        i = tok.end
        continue
      }
      const [v, wild, end] = readBare(text, i)
      const word = text.slice(i, end)
      toks.push({ k: word === 'OR' || word === 'AND' || word === 'NOT' ? word : 'TERM', start: i, end, v, phrase: false, wild })
      i = end
    }
  }
  return toks
}

class Parser {
  i = 0
  private toks: Tok[]
  private length: number
  constructor(toks: Tok[], length: number) {
    this.toks = toks
    this.length = length
  }
  peek(): Tok | undefined { return this.toks[this.i] }
  next(): Tok { return this.toks[this.i++] }
  endsTerm(): boolean {
    const n = this.peek()
    return !n || n.k === 'RP' || n.k === 'OR' || n.k === 'AND'
  }
  or(): Node {
    const parts = [this.and()]
    for (let tok = this.peek(); tok && tok.k === 'OR'; tok = this.peek()) {
      this.next()
      if (this.endsTerm()) throw new QueryError('Expected a term after OR', tok.start, tok.end)
      parts.push(this.and())
    }
    return parts.length === 1 ? parts[0] : { t: 'or', c: parts, s: parts[0].s, e: parts[parts.length - 1].e }
  }
  and(): Node {
    const items: Node[] = []
    for (let tok = this.peek(); tok && tok.k !== 'OR' && tok.k !== 'RP'; tok = this.peek()) {
      if (tok.k === 'AND') {
        if (!items.length) throw new QueryError('AND needs a term before it', tok.start, tok.end)
        this.next()
        if (this.endsTerm()) throw new QueryError('Expected a term after AND', tok.start, tok.end)
        continue
      }
      items.push(this.unary())
    }
    if (!items.length) {
      const tok = this.peek()
      if (!tok) throw new QueryError('Expected a term', this.length)
      if (tok.k === 'OR') throw new QueryError('OR needs a term before it', tok.start, tok.end)
      throw new QueryError("Unmatched ')'", tok.start, tok.end)
    }
    return items.length === 1 ? items[0] : { t: 'and', c: items, s: items[0].s, e: items[items.length - 1].e }
  }
  unary(): Node {
    const tok = this.next()
    if (tok.k === 'NOT' || tok.k === 'NEG') {
      if (this.endsTerm()) throw new QueryError(tok.k === 'NOT' ? 'Expected a term after NOT' : 'Nothing to negate', tok.start, tok.end)
      const c = this.unary()
      return { t: 'not', c, s: tok.start, e: c.e }
    }
    if (tok.k === 'LP') {
      const nxt = this.peek()
      if (nxt && nxt.k === 'RP') throw new QueryError('Empty parentheses', tok.start, nxt.end)
      const node = this.or()
      const close = this.peek()
      if (!close || close.k !== 'RP') throw new QueryError("Missing ')' to close this '('", tok.start, tok.end)
      this.next()
      return { ...node, s: tok.start, e: close.end }
    }
    if (tok.k === 'FIELD') return { t: 'field', f: tok.f, op: tok.op, v: tok.v, wild: tok.wild, s: tok.start, e: tok.end }
    if (tok.k === 'TERM') return { t: 'text', v: tok.v, phrase: tok.phrase, wild: tok.wild, s: tok.start, e: tok.end }
    throw new QueryError('Unexpected word', tok.start, tok.end) // OR/AND/RP cannot reach here
  }
}

/** Query text -> AST; null for an empty query. Throws QueryError. */
export function parseQuery(text: string): Node | null {
  const toks = tokenize(text)
  if (!toks.length) return null
  const parser = new Parser(toks, text.length)
  const node = parser.or()
  const left = parser.peek()
  if (left) throw new QueryError("Unmatched ')'", left.start, left.end)
  return node
}

export type Parsed = { ast: Node | null; error?: undefined } | { ast: null; error: QueryError }

/** Never throws: the AST, or the error with its position (for live feedback while typing). */
export function tryParse(text: string): Parsed {
  try {
    return { ast: parseQuery(text) }
  } catch (e) {
    if (e instanceof QueryError) return { ast: null, error: e }
    throw e
  }
}

/** The AST without source spans (what query-cases.json holds). */
export function stripSpans(n: Node | null): unknown {
  if (!n) return null
  const copy: Record<string, unknown> = { ...n }
  delete copy.s
  delete copy.e
  if (n.t === 'and' || n.t === 'or') copy.c = n.c.map(stripSpans)
  else if (n.t === 'not') copy.c = stripSpans(n.c)
  return copy
}

// ---------------------------------------------------------------- evaluation

const escapeRe = (c: string) => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

function globSource(pattern: string): string {
  let out = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) { out += escapeRe(pattern[i + 1]); i += 1 }
    else out += c === '*' ? '.*' : escapeRe(c)
  }
  return out
}

type Spec = { kind: 'point'; ms: number } | { kind: 'day'; which: 'today' | 'yesterday' } | { kind: 'span'; lo: number; hi: number }

function timeSpec(v: string): Spec | null {
  if (v === 'now') return { kind: 'point', ms: 0 }
  if (v === 'today' || v === 'yesterday') return { kind: 'day', which: v }
  const rel = REL_TIME.exec(v)
  if (rel) return { kind: 'point', ms: UNIT_MS[rel[2]] * Number(rel[1]) }
  const iso = ISO_TIME.exec(v)
  if (!iso) return null
  const [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])]
  const day = new Date(y, mo - 1, d)  // a date without a zone is the viewer's local day
  if (day.getFullYear() !== y || day.getMonth() !== mo - 1 || day.getDate() !== d) return null
  if (iso[4] === undefined) return { kind: 'span', lo: day.getTime(), hi: new Date(y, mo - 1, d + 1).getTime() }
  const when = Date.parse(v)  // no Z or offset: local time
  if (Number.isNaN(when)) return null
  const size = iso[5] === undefined ? UNIT_MS.m : iso[5].includes('.') ? 1 : UNIT_MS.s
  return { kind: 'span', lo: when, hi: when + size }
}

function timePredicate(op: Op, v: string, now: number): Predicate {
  const spec = timeSpec(v) as Spec
  let t: (m: number) => boolean
  if (spec.kind === 'point') {
    const p = now - spec.ms
    t = { ':': (m: number) => m >= p, '=': (m: number) => m >= p, '!=': (m: number) => m < p, '>': (m: number) => m > p, '>=': (m: number) => m >= p, '<': (m: number) => m < p, '<=': (m: number) => m <= p }[op]
  } else {
    let lo: number, hi: number
    if (spec.kind === 'day') {
      const t0 = new Date(now)
      const startOf = (back: number) => new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() - back).getTime()
      lo = spec.which === 'yesterday' ? startOf(1) : startOf(0)
      hi = spec.which === 'yesterday' ? startOf(0) : startOf(-1)
    } else ({ lo, hi } = spec)
    t = { ':': (m: number) => m >= lo && m < hi, '=': (m: number) => m >= lo && m < hi, '!=': (m: number) => !(m >= lo && m < hi), '>': (m: number) => m >= hi, '>=': (m: number) => m >= lo, '<': (m: number) => m < lo, '<=': (m: number) => m < hi }[op]
  }
  return (e) => t(Date.parse(e.time))
}

function fieldPredicate(n: Extract<Node, { t: 'field' }>, now: number): Predicate {
  const { f, op, v, wild } = n
  const name = f.toLowerCase()
  const rx = wild ? new RegExp(`^(?:${globSource(v)})$`, 'is') : null
  const equal = op === ':' || op === '=' || op === '!='
  const wrap = (p: Predicate): Predicate => (op === '!=' ? (e) => !p(e) : p)
  if (name === 'time') return timePredicate(op, v, now)
  if (name === 'level') {
    if (rx) return wrap((e) => rx.test(e.level.toLowerCase()))
    const want = LEVEL_RANK[normLevel(v)]
    const rank = (e: QueryEntry) => LEVEL_RANK[e.level] ?? -1
    if (equal) return wrap((e) => rank(e) === want)
    const cmp = { '>': (r: number) => r > want, '>=': (r: number) => r >= want, '<': (r: number) => r < want, '<=': (r: number) => r <= want }[op as '>' | '>=' | '<' | '<=']
    return (e) => cmp(rank(e))
  }
  if (name === 'area') return rx ? wrap((e) => rx.test(e.area)) : wrap((e) => e.area.toLowerCase() === v.toLowerCase())
  const lookup = (e: QueryEntry): string | undefined => (name === 'line' ? String(e.line) : e.fields[f])
  if (equal) {
    return wrap((e) => {
      const got = lookup(e)
      if (got === undefined) return false
      if (rx) return rx.test(got)
      if (NUMBER.test(got) && NUMBER.test(v)) return Number(got) === Number(v)
      return got.toLowerCase() === v.toLowerCase()
    })
  }
  const want = Number(v)
  const ops = { '>': (x: number) => x > want, '>=': (x: number) => x >= want, '<': (x: number) => x < want, '<=': (x: number) => x <= want }[op as '>' | '>=' | '<' | '<=']
  return (e) => {
    const got = lookup(e)
    return got !== undefined && NUMBER.test(got) && ops(Number(got))
  }
}

/** AST -> predicate(entry). `now` fixes what -1h and today mean. */
export function compileQuery(node: Node | null, now: Date = new Date()): Predicate {
  const at = now.getTime()
  const build = (n: Node): Predicate => {
    if (n.t === 'and') { const ps = n.c.map(build); return (e) => ps.every((p) => p(e)) }
    if (n.t === 'or') { const ps = n.c.map(build); return (e) => ps.some((p) => p(e)) }
    if (n.t === 'not') { const p = build(n.c); return (e) => !p(e) }
    if (n.t === 'field') return fieldPredicate(n, at)
    if (n.wild) { const rx = new RegExp(globSource(n.v), 'is'); return (e) => rx.test(e.message) }
    const low = n.v.toLowerCase()
    return (e) => e.message.toLowerCase().includes(low)
  }
  return node ? build(node) : () => true
}

// ---------------------------------------------------------------- reading entries (offline demo files)

const FIELD_PAIR = /(?:^|\s)([A-Za-z_][\w.-]*)=("(?:[^"\\]|\\.)*"|\S*)/g

function unquote(v: string): string {
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') return v.slice(1, -1).replace(/\\(.)/g, (_m, c: string) => ({ n: '\n', r: '\r', t: '\t' })[c] ?? c)
  return v
}

/** key=value pairs of a log message, same rule as the backend reader. */
export function parseFields(message: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of message.matchAll(FIELD_PAIR)) out[m[1]] = unquote(m[2])
  return out
}

/** The message text before its first key=value pair (the backend's `text`). */
export function messageText(message: string): string {
  const first = new RegExp(FIELD_PAIR.source).exec(message)
  return ((first ? message.slice(0, first.index) : message).trim() || message.trim())
}
