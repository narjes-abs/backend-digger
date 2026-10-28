/** Search-box logic for the Logs page: chips, suggestions, history, filter terms, the summary line. Pure; no React. */
import { formatCount } from '../../../../api/format'
import type { LogSummary } from '../../../../api/dev-real'
import { BUILTIN_FIELDS, tryParse, type Node, type QueryEntry } from './query-lang'

export interface FieldInfo { name: string; count: number; distinct?: number; numeric?: boolean; values: Array<{ value: string; count: number }> }
export interface SavedQuery { label: string; q: string }
export interface Suggestion {
  id: string
  kind: 'field' | 'operator' | 'value' | 'keyword' | 'recent' | 'example'
  label: string
  detail?: string
  /** replace text[from, to) with `insert` */
  from: number
  to: number
  insert: string
}
export interface SuggestContext { fields: FieldInfo[]; areas: string[]; recent: string[]; examples: SavedQuery[] }

export const SAVED_QUERIES: SavedQuery[] = [
  { label: 'errors last hour', q: 'level:error time>-1h' },
  { label: 'slow calls', q: 'ms>1000' },
  { label: 'warnings and errors, not guards', q: 'level>=warn -area:guards' },
  { label: 'one session or run', q: 'session:eval-* OR session:real-check-*' },
  { label: 'failed requests today', q: 'time:today (status:error OR last:error OR code:*)' },
]

export const LEVEL_VALUES = ['debug', 'info', 'warn', 'error']
export const TIME_VALUES = ['-15m', '-1h', '-6h', '-24h', '-7d', 'today', 'yesterday', 'now']
const OPERATORS: Array<[string, string]> = [[':', 'equals (* is a wildcard)'], ['=', 'equals'], ['!=', 'is not'], ['>', 'greater than'], ['>=', 'at least'], ['<', 'less than'], ['<=', 'at most']]
const KEYWORDS: Array<[string, string]> = [['OR', 'either side'], ['AND', 'both (the default)'], ['NOT', 'leave these out']]
const BUILTIN_HINT: Record<string, string> = { level: 'debug, info, warn, error', area: 'ingest, retrieval, agent ...', time: '-1h, today, 2026-10-25', line: 'line number in the file' }
const STOP = new Set([' ', '\t', '\r', '\n', '(', ')'])
const MAX = 8
const FIELD_AT = /^([A-Za-z_][\w.-]*)(>=|<=|!=|:|=|>|<)/

// ---------------------------------------------------------------- filter terms

/** A value as the query language wants it: bare when safe, quoted otherwise. */
export function valueText(v: string): string {
  return /^[^\s()"\\*]+$/.test(v) ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** `field:value`, or `-field:value` to exclude. */
export function filterTerm(field: string, value: string, exclude = false): string {
  return `${exclude ? '-' : ''}${field}:${valueText(value)}`
}

// ---------------------------------------------------------------- chips

export interface Chip {
  id: string
  start: number
  end: number
  raw: string
  negated: boolean
  field?: string
  op?: string
  value: string
  /** the chip is a free text, a field filter, or a larger group */
  kind: 'text' | 'field' | 'group'
  /** "OR" when an OR joins this chip to the previous one */
  join?: 'OR'
}

function describe(n: Node, text: string): Omit<Chip, 'id' | 'start' | 'end' | 'raw' | 'join'> {
  let node = n
  let negated = false
  if (n.t === 'not' && (n.c.t === 'field' || n.c.t === 'text')) { node = n.c; negated = true }
  if (node.t === 'field') return { kind: 'field', negated, field: node.f, op: node.op, value: node.v }
  if (node.t === 'text') return { kind: 'text', negated, value: node.phrase ? `"${node.v}"` : node.v }
  return { kind: 'group', negated: false, value: text.slice(n.s, n.e) }
}

/** Top-level filters of a query as chips (empty on a syntax error). Text stays the source of truth. */
export function chipsOf(text: string): Chip[] {
  const { ast } = tryParse(text)
  if (!ast) return []
  const items = ast.t === 'and' || ast.t === 'or' ? ast.c : [ast]
  return items.map((n, i) => ({ id: `${i}-${n.s}`, start: n.s, end: n.e, raw: text.slice(n.s, n.e), join: ast.t === 'or' && i > 0 ? ('OR' as const) : undefined, ...describe(n, text) }))
}

/** Text without one chip (and the OR/AND that joined it). */
export function removeChip(text: string, chip: Chip): string {
  const chips = chipsOf(text)
  const i = chips.findIndex((c) => c.start === chip.start && c.end === chip.end)
  if (i < 0) return text
  let cut: [number, number] = [chip.start, chip.end]
  if (chips.length > 1) cut = i > 0 ? [chips[i - 1].end, chip.end] : [chip.start, chips[1].start]
  return (text.slice(0, cut[0]) + text.slice(cut[1])).replace(/^\s+/, '')
}

/** Adds a filter term as one more AND-ed chip; the same term a second time removes it (click again to undo). */
export function toggleTerm(text: string, term: string): string {
  const same = chipsOf(text).find((c) => c.raw === term)
  if (same) return removeChip(text, same)
  const t = text.trimEnd()
  const parsed = tryParse(t)
  const root = parsed.ast
  const needsGroup = !!root && root.t === 'or' // `a OR b` + term would bind the term to b only
  if (!t) return term
  return needsGroup ? `(${t}) ${term}` : `${t} ${term}`
}

// ---------------------------------------------------------------- suggestions

const isStop = (c: string) => STOP.has(c)

function inQuote(text: string, caret: number): boolean {
  let open = false
  for (let i = 0; i < caret; i++) {
    if (text[i] === '\\') i += 1
    else if (text[i] === '"') open = !open
  }
  return open
}

function matches(name: string, word: string): number {
  const a = name.toLowerCase()
  const b = word.toLowerCase()
  return a.startsWith(b) ? 0 : a.includes(b) ? 1 : 2
}

/** Suggestions for the word at the caret: field names, operators after a field, values, keywords, recent and saved queries. */
export function suggest(text: string, caret: number, ctx: SuggestContext): Suggestion[] {
  if (inQuote(text, caret)) return []
  let start = caret
  while (start > 0 && !isStop(text[start - 1])) start -= 1
  let end = caret
  while (end < text.length && !isStop(text[end])) end += 1
  let frag = text.slice(start, caret)
  if (frag.startsWith('-') && frag.length >= 1) { start += 1; frag = frag.slice(1) }
  const out: Suggestion[] = []
  const add = (s: Omit<Suggestion, 'id'>) => out.push({ ...s, id: `${s.kind}:${s.insert}:${out.length}` })
  const fieldNames = [...BUILTIN_FIELDS.map((name) => ({ name, builtin: true })), ...ctx.fields.filter((f) => !(BUILTIN_FIELDS as readonly string[]).includes(f.name)).map((f) => ({ name: f.name, builtin: false }))]
  const info = (name: string) => ctx.fields.find((f) => f.name === name)
  const detailOf = (name: string, builtin: boolean) => (builtin ? BUILTIN_HINT[name] : `${info(name)?.count ?? 0} entries`)
  const whole = text.trim() === ''

  const m = FIELD_AT.exec(frag)
  if (m) { // a value after field + operator
    const field = m[1]
    const part = frag.slice(m[0].length)
    if (part.startsWith('"')) return []
    const vFrom = start + m[0].length
    const lname = field.toLowerCase()
    const values: Array<{ value: string; detail?: string }> =
      lname === 'level' ? LEVEL_VALUES.map((value) => ({ value })) :
      lname === 'area' ? ctx.areas.map((value) => ({ value })) :
      lname === 'time' ? TIME_VALUES.map((value) => ({ value })) :
      lname === 'line' ? [] :
      (info(field)?.values ?? []).map((v) => ({ value: v.value, detail: `${v.count}x` }))
    for (const v of values.filter((x) => !part || matches(x.value, part) < 2).sort((a, b) => matches(a.value, part) - matches(b.value, part)).slice(0, MAX)) {
      if (v.value.toLowerCase() === part.toLowerCase() && values.length > 1 && part) continue // already typed in full
      add({ kind: 'value', label: v.value, detail: v.detail, from: vFrom, to: end, insert: `${valueText(v.value)} ` })
    }
    return out
  }

  if (!frag) { // empty word: after a space, or an empty box
    if (whole) {
      for (const r of ctx.recent.slice(0, 5)) add({ kind: 'recent', label: r, detail: 'recent', from: 0, to: text.length, insert: r })
      for (const e of ctx.examples) add({ kind: 'example', label: e.q, detail: e.label, from: 0, to: text.length, insert: e.q })
    } else {
      for (const [kw, detail] of KEYWORDS) add({ kind: 'keyword', label: kw, detail, from: start, to: end, insert: `${kw} ` })
    }
    for (const f of fieldNames.slice(0, whole ? 6 : MAX)) add({ kind: 'field', label: f.name, detail: detailOf(f.name, f.builtin), from: start, to: end, insert: `${f.name}:` })
    return out
  }

  const exact = fieldNames.find((f) => f.name.toLowerCase() === frag.toLowerCase())
  if (exact) for (const [op, detail] of OPERATORS) add({ kind: 'operator', label: `${exact.name}${op}`, detail, from: start, to: end, insert: `${exact.name}${op}` })
  const near = fieldNames.filter((f) => f !== exact && matches(f.name, frag) < 2).sort((a, b) => matches(a.name, frag) - matches(b.name, frag))
  for (const f of near) add({ kind: 'field', label: f.name, detail: detailOf(f.name, f.builtin), from: start, to: end, insert: `${f.name}:` })
  for (const [kw, detail] of KEYWORDS) if (kw.startsWith(frag.toUpperCase()) && frag.length < kw.length) add({ kind: 'keyword', label: kw, detail, from: start, to: end, insert: `${kw} ` })
  return out.slice(0, MAX + OPERATORS.length)
}

/** Text and caret after taking a suggestion. */
export function applySuggestion(text: string, s: Suggestion): { text: string; caret: number } {
  const next = text.slice(0, s.from) + s.insert + text.slice(s.to)
  return { text: next, caret: s.from + s.insert.length }
}

// ---------------------------------------------------------------- history

const RECENT_KEY = 'backend-digger-dev-logs-recent'
const RECENT_MAX = 8

export function pushRecent(list: string[], q: string): string[] {
  const t = q.trim()
  if (!t) return list
  return [t, ...list.filter((x) => x !== t)].slice(0, RECENT_MAX)
}

export function loadRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch { return [] }
}

export function saveRecent(list: string[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch { /* private mode: history is optional */ }
}

// ---------------------------------------------------------------- summary

/** Counts and the fastest/slowest `ms` of some entries (the offline demo computes it; the API sends the same shape). */
export function summarize(rows: QueryEntry[]): LogSummary {
  const timed = rows.filter((e) => /^-?\d+(\.\d+)?$/.test(e.fields.ms ?? ''))
  let ms: LogSummary['ms'] = null
  if (timed.length) {
    const val = (e: QueryEntry) => Number(e.fields.ms)
    const lo = timed.reduce((a, b) => (val(b) < val(a) ? b : a))
    const hi = timed.reduce((a, b) => (val(b) > val(a) ? b : a))
    ms = { count: timed.length, min: val(lo), max: val(hi), min_line: lo.line, max_line: hi.line, min_area: lo.area, max_area: hi.area }
  }
  return { total: rows.length, errors: rows.filter((e) => e.level === 'ERROR').length, warns: rows.filter((e) => e.level === 'WARN').length, ms }
}

/** "142 entries match · 3 errors · fastest 1 ms, slowest 56,687 ms" */
export function summaryLine(s: LogSummary): string {
  if (!s.total) return 'No entries match'
  const parts = [`${formatCount(s.total)} ${s.total === 1 ? 'entry matches' : 'entries match'}`, s.errors ? `${formatCount(s.errors)} ${s.errors === 1 ? 'error' : 'errors'}` : 'no errors']
  if (s.warns) parts.push(`${formatCount(s.warns)} ${s.warns === 1 ? 'warning' : 'warnings'}`)
  if (s.ms) parts.push(s.ms.count > 1 && s.ms.min !== s.ms.max ? `fastest ${formatCount(s.ms.min)} ms, slowest ${formatCount(s.ms.max)} ms` : `${formatCount(s.ms.max)} ms`)
  return parts.join(' · ')
}
