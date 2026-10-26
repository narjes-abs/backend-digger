/** Pure logic of the developer assistant: page-context trimming, markdown/link parsing, event folding, suggestions. */
import type { ModuleId } from '../../../api/dev-types'
import consoleMap from './console-map.json'

export const MAX_CONTEXT_BYTES = 4096

export interface PageSnapshot {
  /** path + query, e.g. /dev/evaluation?tab=compare */
  route: string
  module: string
  tab: string
  title: string
  context: Record<string, unknown>
}

export function byteSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? '').length
}

function shrink(value: unknown, maxItems: number, maxText: number): unknown {
  if (typeof value === 'string') return value.length > maxText ? `${value.slice(0, Math.max(1, maxText - 1))}…` : value
  if (Array.isArray(value)) {
    const kept = value.slice(0, maxItems).map((v) => shrink(v, maxItems, maxText))
    if (value.length > maxItems) kept.push(`…${value.length - maxItems} more`)
    return kept
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shrink(v, maxItems, maxText)]))
  }
  return value
}

/** Makes `context` fit in `maxBytes` of JSON: trims long arrays and strings step by step, then drops trailing keys. */
export function trimContext(context: Record<string, unknown> | undefined, maxBytes = MAX_CONTEXT_BYTES): Record<string, unknown> {
  let current: Record<string, unknown>
  try {
    current = JSON.parse(JSON.stringify(context ?? {})) as Record<string, unknown>
  } catch {
    return {}
  }
  if (byteSize(current) <= maxBytes) return current
  for (const [items, text] of [[20, 300], [10, 200], [5, 120], [3, 80], [1, 60]] as const) {
    current = shrink(current, items, text) as Record<string, unknown>
    if (byteSize(current) <= maxBytes) return current
  }
  const keys = Object.keys(current)
  while (keys.length > 0 && byteSize(current) > maxBytes) delete current[keys.pop() as string]
  return current
}

const ENVELOPE_BYTES = 100
export const MAX_TARGETS = 40

/** The snapshot sent with every message: the whole page object stays within `maxBytes`. `extra` (e.g. the visible targets) is kept whole and reserved first. */
export function buildSnapshot(parts: PageSnapshot, maxBytes = MAX_CONTEXT_BYTES, extra: Record<string, unknown> = {}): PageSnapshot {
  const head = { ...parts, context: {} }
  const room = Math.max(0, maxBytes - byteSize(head) - byteSize(extra) - ENVELOPE_BYTES)
  return { ...parts, context: { ...trimContext(parts.context, room), ...extra } }
}

/** Identity of what is on screen; the badge shows when this differs from the one at the last message. */
export function snapshotKey(s: PageSnapshot): string {
  return JSON.stringify([s.module, s.tab, s.context])
}

/** "Context: Evaluation › Compare (A/B)"; the tab part is left out when the page has no title of its own. */
export function contextLabel(moduleLabel: string, pageTitle?: string): string {
  const t = pageTitle?.trim()
  return t && t !== moduleLabel ? `Context: ${moduleLabel} › ${t}` : `Context: ${moduleLabel}`
}

/* ---------- markdown ---------- */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; label: string; href: string; internal: boolean }
  | { kind: 'target'; label: string; id: string }

export type Block =
  | { kind: 'p'; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'code'; lang: string; text: string }

/** A console element id (data-assist-id): kebab-case. */
const TARGET_ID = /^[a-z0-9][a-z0-9-]{0,80}$/

/** Readable name for an element id: the console map's label, else the id with spaces ("kpi-documents" -> "kpi documents"). */
function targetLabel(id: string): string {
  return findMapTarget(id)?.label ?? id.replace(/-/g, ' ')
}

export function isInternalHref(href: string): boolean {
  return /^\/dev(?:[/?#]|$)/.test(href)
}

export function isSafeHref(href: string): boolean {
  return isInternalHref(href) || /^https?:\/\//i.test(href)
}

const FILE_EXT = 'py|md|ts|tsx|js|json|ya?ml|css|sql|toml|sqlite|sh|txt|html|env\\.example'
const TOKEN = new RegExp(
  [
    '`([^`\\n]+)`', // 1 code
    '\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)', // 2 label, 3 href
    '\\*\\*([^*\\n]+)\\*\\*', // 4 bold
    '(?<![\\w/.:-])(/dev(?:/[\\w.%-]+)*(?:\\?[\\w=&.%-]*)?)', // 5 bare console path
    `(?<![\\w/.:-])((?:[\\w.-]+/)+[\\w.-]+\\.(?:${FILE_EXT}))(?![\\w/])`, // 6 bare file path
  ].join('|'),
  'g',
)

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  const push = (t: string) => { if (t) out.push({ kind: 'text', text: t }) }
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0
    push(text.slice(last, at))
    last = at + m[0].length
    if (m[1] !== undefined) {
      out.push(m[1].startsWith('/dev') && isInternalHref(m[1]) ? { kind: 'link', label: m[1], href: m[1], internal: true } : { kind: 'code', text: m[1] })
    } else if (m[2] !== undefined) {
      const href = m[3]
      const targetId = href.startsWith('target:') ? href.slice(7) : undefined
      if (targetId !== undefined) {
        if (TARGET_ID.test(targetId)) out.push({ kind: 'target', label: TARGET_ID.test(m[2]) ? targetLabel(targetId) : m[2], id: targetId })
        else push(m[2])
      } else if (isSafeHref(href)) out.push({ kind: 'link', label: m[2], href, internal: isInternalHref(href) })
      else push(m[2])
    } else if (m[4] !== undefined) out.push({ kind: 'bold', text: m[4] })
    else if (m[5] !== undefined) {
      const trail = /[.,;:!?)]+$/.exec(m[5])?.[0] ?? ''
      const path = trail ? m[5].slice(0, -trail.length) : m[5]
      out.push({ kind: 'link', label: path, href: path, internal: true })
      push(trail)
    } else if (m[6] !== undefined) out.push({ kind: 'code', text: m[6] })
  }
  push(text.slice(last))
  return out
}

const BULLET = /^\s*[-*]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/

/** Simple markdown: paragraphs, bullet/numbered lists, fenced code (an unclosed fence while streaming counts as code), headings as bold lines. */
export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let para: string[] = []
  let list: { ordered: boolean; items: Inline[][] } | null = null
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'p', inline: parseInline(para.join(' ')) })
    para = []
  }
  const flushList = () => {
    if (list) blocks.push({ kind: 'list', ordered: list.ordered, items: list.items })
    list = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*```(\w*)\s*$/.exec(line)
    if (fence) {
      flushPara(); flushList()
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++])
      blocks.push({ kind: 'code', lang: fence[1], text: body.join('\n') })
      continue
    }
    if (!line.trim()) { flushPara(); flushList(); continue }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line)
    if (heading) {
      flushPara(); flushList()
      blocks.push({ kind: 'p', inline: [{ kind: 'bold', text: heading[1].replace(/\*\*/g, '') }] })
      continue
    }
    const b = BULLET.exec(line)
    const n = b ? null : NUMBERED.exec(line)
    const item = b ?? n
    if (item) {
      flushPara()
      const ordered = !b
      if (list && list.ordered !== ordered) flushList()
      if (!list) list = { ordered, items: [] }
      list.items.push(parseInline(item[1]))
      continue
    }
    flushList()
    para.push(line.trim())
  }
  flushPara(); flushList()
  return blocks
}

/* ---------- events ---------- */

interface Env<T extends string, D> { type: T; data: D; seq?: number; session_id?: string }
export type AssistantEvent =
  | Env<'status', { stage?: string; label?: string }>
  | Env<'tool_call', { call_id: string; name: string; args?: Record<string, unknown> }>
  | Env<'tool_result', { call_id: string; name?: string; ok?: boolean; result?: Record<string, unknown>; ms?: number }>
  | Env<'token', { text: string }>
  | Env<'source', { id?: string; title?: string; location?: string; path?: string; snippet?: string; score?: number }>
  | Env<'ui_action', { action?: string; route?: string; target?: string; label?: string }>
  | Env<'error', { code?: string; message: string; recoverable?: boolean }>
  | Env<'done', { message_id?: string; usage?: { input_tokens: number; output_tokens: number }; follow_ups?: string[] }>

export interface ToolLine { id: string; name: string; args?: Record<string, unknown>; state: 'running' | 'ok' | 'failed'; ms?: number; result?: Record<string, unknown> }
export interface SourceRef { id: string; label: string; location?: string }

export interface Turn {
  text: string
  status: string
  tools: ToolLine[]
  sources: SourceRef[]
  followUps: string[]
  done: boolean
  error?: string
}

export const emptyTurn = (): Turn => ({ text: '', status: '', tools: [], sources: [], followUps: [], done: false })

export function toolSentence(name: string, state: ToolLine['state']): string {
  const label = name.replace(/_/g, ' ')
  return state === 'running' ? `Running ${label}` : state === 'failed' ? `${label} failed` : `Used ${label}`
}

/** Folds one event into the turn (pure: returns a new turn). Unknown events are ignored. */
export function foldEvent(turn: Turn, event: AssistantEvent): Turn {
  switch (event.type) {
    case 'status':
      return { ...turn, status: event.data.label ?? event.data.stage ?? '' }
    case 'token':
      return { ...turn, text: turn.text + (event.data.text ?? ''), status: '' }
    case 'tool_call':
      return { ...turn, status: '', tools: [...turn.tools, { id: event.data.call_id, name: event.data.name, args: event.data.args, state: 'running' }] }
    case 'tool_result': {
      const d = event.data
      const known = turn.tools.some((t) => t.id === d.call_id)
      const apply = (t: ToolLine): ToolLine => ({ ...t, state: d.ok === false ? 'failed' : 'ok', ms: d.ms, result: d.result })
      const tools = known ? turn.tools.map((t) => (t.id === d.call_id ? apply(t) : t)) : [...turn.tools, apply({ id: d.call_id, name: d.name ?? 'tool', state: 'running' })]
      return { ...turn, tools }
    }
    case 'source': {
      const d = event.data
      const label = d.location ?? d.path ?? d.title ?? d.id ?? ''
      if (!label || turn.sources.some((s) => s.label === label)) return turn
      return { ...turn, sources: [...turn.sources, { id: d.id ?? label, label, location: d.location }] }
    }
    case 'error':
      return { ...turn, status: '', done: true, error: event.data.message }
    case 'done':
      return { ...turn, status: '', done: true, followUps: (event.data.follow_ups ?? []).filter((q) => typeof q === 'string' && q.trim()).slice(0, 3) }
    default:
      return turn
  }
}

export function foldEvents(events: AssistantEvent[]): Turn {
  return events.reduce(foldEvent, emptyTurn())
}

/* ---------- suggestions ---------- */

const GENERIC = ['What can I do on this page?', 'What looks wrong or worth checking here?', 'Where is this explained in the docs?']

const SUGGESTIONS: Record<ModuleId, string[]> = {
  overview: ['What needs my attention today?', 'Why did errors go up in the last 7 days?', 'What do these key numbers mean?'],
  ingest: ['Why did some files fail to ingest?', 'How do I add a new data source?', 'What happens in an index run?'],
  pipeline: ['What does the active profile change compared with default?', 'Which setting affects retrieval quality most?', 'What happens to my unsaved changes?'],
  testlab: ['Why did the last question get a weak answer?', 'What does the trace summary tell me?', 'How do search modes differ?'],
  evaluation: ['Which run is better and by how much?', 'What do these metrics mean?', 'How do I start a new evaluation run?'],
  vectors: ['What do clusters on this map mean?', 'Why are some chunks near duplicates?', 'How do I find the chunk behind an answer?'],
  reports: ['What is the main finding in this report?', 'Which questions are not answered well?', 'How fresh is the knowledge base?'],
  logs: ['What are the most frequent errors here?', 'Which area has the highest error share?', 'Where is the raw log file written?'],
  diagrams: ['What does this diagram show?', 'How are the diagrams rebuilt?', 'Which docs changes are still pending in the diagrams?'],
}

/** Three questions: the model's follow-ups for the current page when there are any, otherwise static per module. */
export function suggestionsFor(module: string, followUps: string[] = []): string[] {
  const fu = followUps.filter(Boolean).slice(0, 3)
  if (fu.length) return fu
  return SUGGESTIONS[module as ModuleId] ?? GENERIC
}

/* ---------- ui_action: navigate / highlight / scroll ---------- */

export interface UiAction { action: 'navigate' | 'highlight' | 'scroll'; route?: string; target?: string; label?: string }

interface MapTarget { id: string; label: string; description?: string; /** route params needed to see the target (e.g. a run id) */ params?: Record<string, string> }
interface MapTab { id: string; label: string; query: string; route: string; targets: MapTarget[] }
interface MapModule { module: string; label: string; route: string; tabs: MapTab[]; targets: MapTarget[] }
export interface ConsoleMap { modules: MapModule[] }
export const CONSOLE_MAP = consoleMap as ConsoleMap


/** Accepts only well-formed actions: in-app /dev routes and kebab-case target ids. Anything else is dropped. */
export function validateUiAction(raw: { action?: string; route?: string; target?: string; label?: string }): UiAction | null {
  const action = raw.action
  if (action !== 'navigate' && action !== 'highlight' && action !== 'scroll') return null
  const route = typeof raw.route === 'string' && raw.route ? raw.route.slice(0, 300) : undefined
  const target = typeof raw.target === 'string' && raw.target ? raw.target : undefined
  if (route && !isInternalHref(route)) return null
  if (target && !TARGET_ID.test(target)) return null
  if (action === 'navigate' && !route) return null
  if (action !== 'navigate' && !target) return null
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : undefined
  return { action, route, target, label }
}

export function splitRoute(route: string): { path: string; params: URLSearchParams } {
  const [pathAndQuery] = route.split('#')
  const i = pathAndQuery.indexOf('?')
  return { path: i < 0 ? pathAndQuery : pathAndQuery.slice(0, i), params: new URLSearchParams(i < 0 ? '' : pathAndQuery.slice(i + 1)) }
}

export function findMapTarget(id: string, map: ConsoleMap = CONSOLE_MAP): MapTarget | undefined {
  for (const m of map.modules) {
    const hit = m.targets.find((t) => t.id === id) ?? m.tabs.flatMap((t) => t.targets).find((t) => t.id === id)
    if (hit) return hit
  }
  return undefined
}

/** "Evaluation › Compare (A/B)" for an in-app route; undefined when the route is not a console page. */
export function routeLabel(route: string, map: ConsoleMap = CONSOLE_MAP): string | undefined {
  const { path, params } = splitRoute(route)
  const seg = /^\/dev\/([^/]+)/.exec(path)?.[1]
  const mod = map.modules.find((m) => m.module === seg)
  if (!mod) return undefined
  const tab = mod.tabs.find((t) => t.id === params.get('tab'))
  return tab ? `${mod.label} › ${tab.label}` : mod.label
}

/** In-app route to the page that shows a target, with the params it needs ("/dev/evaluation?tab=runs&run=latest"). */
export function targetRoute(id: string, map: ConsoleMap = CONSOLE_MAP): string | undefined {
  for (const m of map.modules) {
    const tab = m.tabs.find((t) => t.targets.some((x) => x.id === id))
    const target = tab ? tab.targets.find((x) => x.id === id) : m.targets.find((x) => x.id === id)
    if (!target) continue
    const { path, params } = splitRoute(tab?.route ?? m.route)
    for (const [k, v] of Object.entries(target.params ?? {})) params.set(k, v)
    const q = params.toString()
    return q ? `${path}?${q}` : path
  }
  return undefined
}

/** The chip text while the console is still looking for the element: no claim yet. */
export function describePending(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  if (a.action === 'navigate') return describeUiAction(a, map)
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  return `Looking for ${what}...`
}

/** The chip text when the element never showed up. */
export function describeMissing(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  return `Could not find ${what} on this page`
}

/** The chip text under an answer: "Went to Evaluation › Compare (A/B) · highlighted Faithfulness". */
export function describeUiAction(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  const where = a.route ? (routeLabel(a.route, map) ?? a.route) : undefined
  const parts: string[] = []
  if (where) parts.push(`Went to ${where}`)
  if (a.action === 'highlight' && what) parts.push(where ? `highlighted ${what}` : `Highlighted ${what}`)
  if (a.action === 'scroll' && what) parts.push(where ? `scrolled to ${what}` : `Scrolled to ${what}`)
  return parts.join(' · ')
}

/* ---------- voice: sentence chunking for streamed speech ---------- */

const ABBREV = /(?:\b(?:e\.g|i\.e|vs|fig|dr|mr|mrs|ms))\.$/i

/** Plain text for a speech engine: no markdown marks, code blocks replaced by a short phrase, links read by their label. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' (code omitted). ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Takes the complete sentences out of a streaming buffer. A sentence ends at . ! ? followed by whitespace (so 0.83 and
 * file names stay whole) or at a line break; chunks shorter than `minLen` wait for the next sentence; an open code fence
 * is held back. `final` flushes whatever is left.
 */
export function takeSentences(buffer: string, final = false, minLen = 24): { sentences: string[]; rest: string } {
  let limit = buffer.length
  const fences = buffer.match(/```/g)?.length ?? 0
  if (fences % 2 === 1 && !final) limit = buffer.lastIndexOf('```')
  const head = buffer.slice(0, limit)
  const sentences: string[] = []
  let start = 0
  let i = 0
  while (i < head.length) {
    const c = head[i]
    const next = head[i + 1]
    const end = (c === '\n') || ((c === '.' || c === '!' || c === '?') && next !== undefined && /\s/.test(next) && !ABBREV.test(head.slice(Math.max(0, i - 8), i + 1)))
    if (end) {
      const chunk = head.slice(start, i + 1)
      if (speakable(chunk).length >= minLen) { sentences.push(chunk); start = i + 1 }
    }
    i++
  }
  let rest = buffer.slice(start)
  if (final && rest.trim()) { sentences.push(rest); rest = '' }
  return { sentences: sentences.map(speakable).filter(Boolean), rest }
}

/* ---------- session and request ---------- */

export function newSessionId(): string {
  const rnd = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return rnd.replace(/-/g, '').slice(0, 16)
}

/** Friendly text for a failed request; `status` is the HTTP status when the server answered at all. */
export function offlineMessage(error: unknown, status?: number): string {
  if (status === 404 || status === 405) return 'The assistant is not available on this backend yet (POST /assistant/chat was not found).'
  if (status === undefined) return 'The assistant needs the backend, and it is not reachable right now.'
  return error instanceof Error ? error.message : String(error)
}
