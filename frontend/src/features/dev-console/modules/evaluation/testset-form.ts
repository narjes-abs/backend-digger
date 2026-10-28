import type { ExpectedTool, TestQuestion } from './eval-types'

// ---------- test set editing ----------

/** `tools` is the editable JSON of `expected_tools`: empty = not checked, `[]` = no tool expected. */
export interface FormQuestion { id: string; question: string; apis: string; sources: string; reference: string; tags: string; expected_tool: string | null; tools: string }
const splitList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
export const toolsToText = (t: ExpectedTool[] | null | undefined): string => (t === null || t === undefined ? '' : JSON.stringify(t, null, 2))

/** Parse the tools editor text. Blank = not checked (null); otherwise a JSON list of {name, args?}. Returns an error text for bad input. */
export function parseToolsText(text: string): { value: ExpectedTool[] | null } | { error: string } {
  if (!text.trim()) return { value: null }
  let data: unknown
  try { data = JSON.parse(text) } catch { return { error: 'expected tools: not valid JSON' } }
  if (!Array.isArray(data)) return { error: 'expected tools: must be a list, e.g. [{"name": "find_api"}]' }
  for (const [i, t] of data.entries()) {
    const o = t as { name?: unknown; args?: unknown } | null
    if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !o.name.trim()) return { error: `expected tools: item ${i + 1} needs a "name"` }
    if (o.args !== undefined && (typeof o.args !== 'object' || o.args === null || Array.isArray(o.args))) return { error: `expected tools: "args" of item ${i + 1} must be an object` }
  }
  return { value: data as ExpectedTool[] }
}


export const toForm = (q: TestQuestion): FormQuestion => ({ id: q.id, question: q.question, apis: q.expected_apis.join(', '), sources: (q.expected_sources ?? []).join(', '), reference: q.reference ?? '', tags: (q.tags ?? []).join(', '), expected_tool: q.expected_tool ?? null, tools: toolsToText(q.expected_tools) })
export const fromForm = (f: FormQuestion): TestQuestion => {
  const parsed = parseToolsText(f.tools)
  return { id: f.id.trim(), question: f.question.trim(), expected_apis: splitList(f.apis), expected_sources: splitList(f.sources), reference: f.reference.trim(), expected_tool: f.expected_tool, expected_tools: 'value' in parsed ? parsed.value : null, tags: splitList(f.tags) }
}

/** One message per problem, keyed by row index; empty map = valid. */
export function validateTestset(rows: FormQuestion[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  const add = (i: number, m: string) => out.set(i, [...(out.get(i) ?? []), m])
  const counts = new Map<string, number>()
  rows.forEach((r) => counts.set(r.id.trim(), (counts.get(r.id.trim()) ?? 0) + 1))
  rows.forEach((r, i) => {
    if (!r.id.trim()) add(i, 'id is required')
    else if ((counts.get(r.id.trim()) ?? 0) > 1) add(i, 'id must be unique')
    if (!r.question.trim()) add(i, 'question is required')
    const t = parseToolsText(r.tools)
    if ('error' in t) add(i, t.error)
  })
  return out
}

export function nextId(rows: Array<{ id: string }>): string {
  let n = rows.length + 1
  while (rows.some((r) => r.id === `q${n}`)) n += 1
  return `q${n}`
}

function toolsOf(v: unknown, i: number): ExpectedTool[] {
  const r = parseToolsText(JSON.stringify(v))
  if ('error' in r) throw new Error(`Item ${i + 1}: ${r.error}`)
  return r.value ?? []
}

/** Parse imported JSON: a list, or {questions: [...]}. Throws a readable Error on bad input. */
export function parseTestsetJson(text: string): TestQuestion[] {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('This is not valid JSON.') }
  const list = Array.isArray(data) ? data : (data as { questions?: unknown } | null)?.questions
  if (!Array.isArray(list)) throw new Error('Expected a list of questions.')
  return list.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`Item ${i + 1} is not an object.`)
    const o = raw as Record<string, unknown>
    if (typeof o.question !== 'string' || !o.question.trim()) throw new Error(`Item ${i + 1} has no question.`)
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    return {
      id: typeof o.id === 'string' && o.id.trim() ? o.id : `q${i + 1}`,
      question: o.question,
      expected_apis: strs(o.expected_apis),
      expected_sources: strs(o.expected_sources),
      reference: typeof o.reference === 'string' ? o.reference : '',
      expected_tool: typeof o.expected_tool === 'string' ? o.expected_tool : null,
      expected_tools: o.expected_tools === null || o.expected_tools === undefined ? null : toolsOf(o.expected_tools, i),
      tags: strs(o.tags),
    }
  })
}
export const exportTestsetJson = (rows: TestQuestion[]): string => JSON.stringify(rows, null, 2)
