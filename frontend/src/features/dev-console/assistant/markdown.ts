/** Tiny markdown for assistant answers: inline tokens (code, bold, links, console paths, element targets) and blocks. */
import { findMapTarget } from './console-map'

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
export const TARGET_ID = /^[a-z0-9][a-z0-9-]{0,80}$/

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
