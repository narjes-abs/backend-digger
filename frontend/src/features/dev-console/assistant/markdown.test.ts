import { describe, expect, it } from 'vitest'
import { isInternalHref, parseInline, parseMarkdown } from './markdown'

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
