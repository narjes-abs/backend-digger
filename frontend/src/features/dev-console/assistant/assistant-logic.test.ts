import { describe, expect, it } from 'vitest'
import {
  buildSnapshot, byteSize, CONSOLE_MAP, contextLabel, describeMissing, describePending, describeUiAction, emptyTurn, findMapTarget, routeLabel, targetRoute, speakable, takeSentences, validateUiAction, foldEvent, foldEvents, isInternalHref, MAX_CONTEXT_BYTES, parseInline, parseMarkdown, snapshotKey, suggestionsFor, trimContext,
} from './assistant-logic'
import type { AssistantEvent } from './assistant-logic'

describe('trimContext', () => {
  it('keeps small contexts untouched', () => {
    const c = { a: 1, rows: ['x', 'y'] }
    expect(trimContext(c)).toEqual(c)
  })
  it('trims big arrays and long strings under the limit', () => {
    const c = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'word '.repeat(60) })), note: 'n'.repeat(9000) }
    const out = trimContext(c)
    expect(byteSize(out)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
    expect(Array.isArray(out.rows)).toBe(true)
  })
  it('marks how many array items were cut', () => {
    const out = trimContext({ rows: Array.from({ length: 300 }, (_, i) => `row number ${i} `.repeat(3)) }, 600)
    const rows = out.rows as string[]
    expect(rows[rows.length - 1]).toMatch(/^…\d+ more$/)
  })
  it('drops trailing keys as the last resort', () => {
    const c: Record<string, unknown> = {}
    for (let i = 0; i < 200; i++) c[`key${i}`] = 'v'.repeat(50)
    expect(byteSize(trimContext(c, 500))).toBeLessThanOrEqual(500)
  })
  it('does not mutate the input and survives cycles', () => {
    const c = { rows: [1, 2, 3] }
    trimContext(c, 5)
    expect(c.rows).toHaveLength(3)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(trimContext(loop)).toEqual({})
  })
})

describe('snapshot', () => {
  it('keeps the whole page object within 4 KB', () => {
    const s = buildSnapshot({ route: '/dev/logs?area=api', module: 'logs', tab: 'api', title: 'Logs', context: { rows: Array.from({ length: 500 }, (_, i) => ({ i, m: 'message text '.repeat(10) })) } })
    expect(byteSize(s)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
  })
  it('key changes with tab and context, not with route noise', () => {
    const base = { route: '/dev/x', module: 'logs', tab: 'a', title: 'T', context: { n: 1 } }
    expect(snapshotKey(base)).toBe(snapshotKey({ ...base, route: '/dev/x?z=1' }))
    expect(snapshotKey(base)).not.toBe(snapshotKey({ ...base, tab: 'b' }))
    expect(snapshotKey(base)).not.toBe(snapshotKey({ ...base, context: { n: 2 } }))
  })
  it('labels the chip', () => {
    expect(contextLabel('Evaluation', 'Compare')).toBe('Context: Evaluation › Compare')
    expect(contextLabel('Overview')).toBe('Context: Overview')
  })
})

describe('links and markdown', () => {
  it('only /dev paths are internal', () => {
    expect(isInternalHref('/dev/evaluation?tab=compare')).toBe(true)
    expect(isInternalHref('/dev')).toBe(true)
    expect(isInternalHref('/devious')).toBe(false)
    expect(isInternalHref('https://example.com')).toBe(false)
  })
  it('parses markdown links, drops unsafe ones', () => {
    expect(parseInline('see [compare](/dev/evaluation?tab=compare) and [x](javascript:void)')).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'link', label: 'compare', href: '/dev/evaluation?tab=compare', internal: true },
      { kind: 'text', text: ' and ' },
      { kind: 'text', text: 'x' },
    ])
  })
  it('links bare console paths without the trailing dot', () => {
    const out = parseInline('Open /dev/logs?area=api.')
    expect(out[1]).toEqual({ kind: 'link', label: '/dev/logs?area=api', href: '/dev/logs?area=api', internal: true })
    expect(out[2]).toEqual({ kind: 'text', text: '.' })
  })
  it('renders file paths as code, with or without backticks', () => {
    expect(parseInline('in docs/evaluation-module.md and `core/eval/runner.py`')).toEqual([
      { kind: 'text', text: 'in ' },
      { kind: 'code', text: 'docs/evaluation-module.md' },
      { kind: 'text', text: ' and ' },
      { kind: 'code', text: 'core/eval/runner.py' },
    ])
  })
  it('does not treat a url as a file path', () => {
    expect(parseInline('https://example.com/a/b.md')).toEqual([{ kind: 'text', text: 'https://example.com/a/b.md' }])
  })
  it('parses bold', () => {
    expect(parseInline('a **b** c')[1]).toEqual({ kind: 'bold', text: 'b' })
  })
  it('splits paragraphs, lists and code', () => {
    const blocks = parseMarkdown('Intro line\ncontinues\n\n- one\n- two\n\n1. first\n2. second\n\n```py\nx = 1\n```')
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'list', 'list', 'code'])
    expect(blocks[1]).toMatchObject({ kind: 'list', ordered: false })
    expect(blocks[2]).toMatchObject({ kind: 'list', ordered: true })
    expect(blocks[3]).toEqual({ kind: 'code', lang: 'py', text: 'x = 1' })
  })
  it('treats an unclosed fence (streaming) as code', () => {
    expect(parseMarkdown('Text\n```\nprint(1)')[1]).toEqual({ kind: 'code', lang: '', text: 'print(1)' })
  })
})

describe('target links', () => {
  it('turns a target: link into a clickable element name', () => {
    expect(parseInline('See [Documents KPI](target:kpi-documents) now')).toEqual([
      { kind: 'text', text: 'See ' }, { kind: 'target', label: 'Documents KPI', id: 'kpi-documents' }, { kind: 'text', text: ' now' },
    ])
  })
  it('shows the map label when the visible text is just the id', () => {
    expect(parseInline('[kpi-documents](target:kpi-documents)')).toEqual([{ kind: 'target', label: 'Documents KPI', id: 'kpi-documents' }])
  })
  it('drops a malformed target id to plain text', () => {
    expect(parseInline('[Bad](target:Bad_Id!)')).toEqual([{ kind: 'text', text: 'Bad' }])
    expect(parseInline('[Bad](target:)')).toEqual([{ kind: 'text', text: 'Bad' }])
  })
})

describe('foldEvents', () => {
  const ev = (type: string, data: object) => ({ type, data }) as unknown as AssistantEvent
  it('builds text, tools, sources and follow-ups', () => {
    const t = foldEvents([
      ev('status', { label: 'Thinking' }),
      ev('tool_call', { call_id: 'c1', name: 'get_eval_run', args: { id: 'r1' } }),
      ev('tool_result', { call_id: 'c1', name: 'get_eval_run', ok: true, ms: 12, result: {} }),
      ev('source', { id: 's1', location: 'docs/evaluation-module.md' }),
      ev('source', { id: 's2', location: 'docs/evaluation-module.md' }),
      ev('token', { text: 'On this ' }),
      ev('token', { text: 'page' }),
      ev('done', { follow_ups: ['a', 'b', 'c', 'd'] }),
    ])
    expect(t.text).toBe('On this page')
    expect(t.tools).toEqual([{ id: 'c1', name: 'get_eval_run', args: { id: 'r1' }, state: 'ok', ms: 12, result: {} }])
    expect(t.sources).toHaveLength(1)
    expect(t.followUps).toEqual(['a', 'b', 'c'])
    expect(t.done).toBe(true)
    expect(t.status).toBe('')
  })
  it('marks failed tools and keeps unmatched results', () => {
    const t = foldEvents([ev('tool_call', { call_id: 'c1', name: 'x' }), ev('tool_result', { call_id: 'c1', ok: false }), ev('tool_result', { call_id: 'c2', name: 'y', ok: true })])
    expect(t.tools.map((x) => x.state)).toEqual(['failed', 'ok'])
  })
  it('stops on error and ignores unknown events', () => {
    const t = foldEvent(foldEvent(emptyTurn(), ev('error', { message: 'boom' })), ev('weird', {}))
    expect(t.error).toBe('boom')
    expect(t.done).toBe(true)
  })
})

describe('suggestions', () => {
  it('prefers follow-ups, else three static per module', () => {
    expect(suggestionsFor('logs', ['x'])).toEqual(['x'])
    for (const m of ['overview', 'ingest', 'pipeline', 'testlab', 'evaluation', 'logs', 'diagrams']) expect(suggestionsFor(m)).toHaveLength(3)
    expect(suggestionsFor('unknown')).toHaveLength(3)
  })
})

describe('snapshot targets', () => {
  it('keeps extra fields whole and still fits in 4 KB', () => {
    const targets = Array.from({ length: 40 }, (_, i) => `some-target-id-${i}`)
    const s = buildSnapshot({ route: '/dev/x', module: 'logs', tab: '', title: 'T', context: { rows: Array.from({ length: 300 }, (_, i) => `row ${i} `.repeat(20)) } }, MAX_CONTEXT_BYTES, { targets })
    expect(s.context.targets).toEqual(targets)
    expect(byteSize(s)).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
  })
})

describe('ui_action', () => {
  it('accepts well-formed actions', () => {
    expect(validateUiAction({ action: 'navigate', route: '/dev/evaluation?tab=compare' })).toEqual({ action: 'navigate', route: '/dev/evaluation?tab=compare', target: undefined, label: undefined })
    expect(validateUiAction({ action: 'highlight', target: 'eval-metric-faithfulness', label: ' Faithfulness ' })?.label).toBe('Faithfulness')
    expect(validateUiAction({ action: 'scroll', route: '/dev/logs', target: 'logs-entries' })?.action).toBe('scroll')
  })
  it('rejects outside routes, bad ids and incomplete actions', () => {
    expect(validateUiAction({ action: 'navigate', route: 'https://evil.example' })).toBeNull()
    expect(validateUiAction({ action: 'navigate', route: '//evil.example/dev/x' })).toBeNull()
    expect(validateUiAction({ action: 'highlight', target: 'x"] , body' })).toBeNull()
    expect(validateUiAction({ action: 'highlight' })).toBeNull()
    expect(validateUiAction({ action: 'navigate' })).toBeNull()
    expect(validateUiAction({ action: 'delete', target: 'a' })).toBeNull()
  })
  it('describes the chip from the console map', () => {
    expect(routeLabel('/dev/evaluation?tab=compare')).toBe('Evaluation › Compare (A/B)')
    expect(routeLabel('/dev/logs')).toBe('Logs')
    expect(routeLabel('/elsewhere')).toBeUndefined()
    expect(describeUiAction({ action: 'highlight', route: '/dev/evaluation?tab=compare', target: 'eval-verdict', label: 'Faithfulness' })).toBe('Went to Evaluation › Compare (A/B) · highlighted Faithfulness')
    expect(describeUiAction({ action: 'navigate', route: '/dev/logs?area=api' })).toBe('Went to Logs')
    expect(describeUiAction({ action: 'highlight', target: 'eval-verdict' })).toBe('Highlighted Verdict')
  })
})

describe('speech chunking', () => {
  it('emits complete sentences and keeps the unfinished tail', () => {
    const r = takeSentences('The first answer is here. The second one is still being wri')
    expect(r.sentences).toEqual(['The first answer is here.'])
    expect(r.rest).toBe(' The second one is still being wri')
  })
  it('streams token by token without repeating or losing text', () => {
    const full = 'On this page the verdict is clear. Run B wins on faithfulness (0.83 against 0.71)! Check docs/evaluation-module.md for details.'
    let buf = ''
    const said: string[] = []
    for (const ch of full) {
      buf += ch
      const r = takeSentences(buf)
      said.push(...r.sentences)
      buf = r.rest
    }
    said.push(...takeSentences(buf, true).sentences)
    expect(said.join(' ')).toBe(full.replace(/\s+/g, ' '))
    expect(said).toHaveLength(3)
  })
  it('does not split decimals, file names or abbreviations', () => {
    expect(takeSentences('Score 0.83 in docs/a.md, e.g. for run B is good.', true).sentences).toHaveLength(1)
  })
  it('holds back an open code fence, and a short bit waits for the next sentence', () => {
    expect(takeSentences('Here is code. Then:\n```py\nx = 1. y = 2\n').rest).toContain('```py')
    expect(takeSentences('Yes. And then a much longer second sentence follows here. ', false).sentences).toEqual(['Yes. And then a much longer second sentence follows here.'])
  })
  it('flushes the rest at the end', () => {
    expect(takeSentences('Short tail', true)).toEqual({ sentences: ['Short tail'], rest: '' })
  })
  it('strips markdown for speech', () => {
    expect(speakable('Use **bold**, `code` and [a link](/dev/logs).\n- item one\n```py\nx=1\n```')).toBe('Use bold, code and a link. item one (code omitted).')
  })
})

describe('console map', () => {
  const files = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const mapIds = new Set<string>()
  for (const m of CONSOLE_MAP.modules) {
    m.targets.forEach((t) => mapIds.add(t.id))
    m.tabs.forEach((t) => t.targets.forEach((x) => mapIds.add(x.id)))
  }
  const source = Object.values(files).join('\n')

  it('has one Playground page with a mode choice, no tabs, and routes search targets to the custom mode', () => {
    const m = CONSOLE_MAP.modules.find((x) => x.module === 'testlab')
    expect(m?.label).toBe('Playground')
    expect(m?.tabs).toEqual([])
    expect(findMapTarget('playground-mode')).toBeDefined()
    expect(targetRoute('search-modes')).toBe('/dev/testlab?mode=custom')
    expect(targetRoute('playground-trace')).toBe('/dev/testlab?mode=profile')
    expect(routeLabel('/dev/testlab?mode=custom')).toBe('Playground')
  })
  it('lists every console module with a route', () => {
    expect(CONSOLE_MAP.modules.map((m) => m.module)).toEqual(['overview', 'ingest', 'pipeline', 'testlab', 'evaluation', 'logs', 'diagrams'])
    for (const m of CONSOLE_MAP.modules) {
      expect(m.route).toBe(`/dev/${m.module}`)
      for (const t of m.tabs) expect(t.route).toBe(`${m.route}?${t.query}`)
    }
  })
  it('has kebab-case ids, labels and descriptions', () => {
    for (const m of CONSOLE_MAP.modules) for (const t of [...m.targets, ...m.tabs.flatMap((x) => x.targets)]) {
      expect(t.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(t.label.length).toBeGreaterThan(0)
      expect(t.description?.length).toBeGreaterThan(0)
    }
    expect(findMapTarget('eval-verdict')?.label).toBe('Verdict')
  })
  it('every data-assist-id in the code is in the map (dynamic ones by prefix)', () => {
    const literal = [...source.matchAll(/(?:data-assist-id|noteAssistId)="([a-z0-9-]+)"/g)].map((m) => m[1])
    const dynamic = [...source.matchAll(/data-assist-id=\{`([a-z0-9-]*)\$\{/g)].map((m) => m[1])
    expect(literal.length).toBeGreaterThan(30)
    for (const id of literal) expect(mapIds.has(id), `${id} missing from console-map.json`).toBe(true)
    for (const prefix of dynamic) expect([...mapIds].some((id) => id.startsWith(prefix)) || prefix === 'eval-run-', `no id with prefix ${prefix}`).toBe(true)
  })
  it('every id in the map exists in the code', () => {
    const literal = new Set([...source.matchAll(/(?:data-assist-id|noteAssistId)="([a-z0-9-]+)"/g)].map((m) => m[1]))
    const dynamic = [...source.matchAll(/data-assist-id=\{`([a-z0-9-]*)\$\{/g)].map((m) => m[1])
    for (const id of mapIds) expect(literal.has(id) || dynamic.some((p) => id.startsWith(p)), `${id} is in the map but not in the code`).toBe(true)
  })
})

describe('targets in sub-views declare the route params they need', () => {
  it('faithfulness tile lives in an opened run: run=latest', () => {
    expect(targetRoute('eval-tile-faithfulness')).toBe('/dev/evaluation?tab=runs&run=latest')
    expect(targetRoute('eval-run-detail')).toBe('/dev/evaluation?tab=runs&run=latest')
  })
  it('compare rows need the compare tab; plain targets keep their page', () => {
    expect(targetRoute('eval-metric-faithfulness')).toBe('/dev/evaluation?tab=compare')
    expect(targetRoute('kpi-chunks')).toBe('/dev/overview')
    expect(targetRoute('no-such-target')).toBeUndefined()
  })
  it('chip text makes no claim until the element is found', () => {
    const a = { action: 'highlight' as const, target: 'eval-tile-faithfulness', label: 'Faithfulness' }
    expect(describePending(a)).toBe('Looking for Faithfulness...')
    expect(describeUiAction(a)).toBe('Highlighted Faithfulness')
    expect(describeMissing(a)).toBe('Could not find Faithfulness on this page')
  })
})
