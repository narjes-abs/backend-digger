import { describe, expect, it } from 'vitest'
import { emptyFileState } from '../../../../api/dev-logic'
import { fileChunks, fileOutcome, findLogLine, isHttpUrl, kindFromName, stageLine } from './helpers'

describe('ingest helpers', () => {
  it('finds log lines', () => {
    const t = 'a\nfile=x stage=1\nb\nfile=x stage=2'
    expect(findLogLine(t, 'file=x')).toBe(2)
    expect(findLogLine(t, 'file=x', true)).toBe(4)
    expect(findLogLine(t, 'nope')).toBeUndefined()
  })
  it('maps names to kinds', () => {
    expect(kindFromName('A.JSON')).toBe('json')
    expect(kindFromName('x.tex')).toBe('latex')
    expect(kindFromName('x.md')).toBe('text')
    expect(kindFromName('x.pdf')).toBe('pdf')
    expect(kindFromName('x.docx')).toBe('docx')
    expect(kindFromName('noext')).toBe('unknown')
  })
  it('validates urls', () => {
    expect(isHttpUrl('https://example.com/openapi.json')).toBe(true)
    expect(isHttpUrl('ftp://example.com')).toBe(false)
    expect(isHttpUrl('nope')).toBe(false)
  })
  it('words stage lines and outcomes', () => {
    const f = emptyFileState('a.json')
    expect(fileOutcome(f)).toBe('waiting')
    f.stages.embedding = { status: 'running', done: 120, total: 340, message: '' }
    expect(stageLine('embedding', f.stages.embedding)).toBe('Embedding 120 / 340 chunks')
    expect(fileOutcome(f)).toBe('running')
    expect(fileChunks(f)).toBe(340)
    f.stages.saving = { status: 'failed', done: 0, total: 0, message: '' }
    expect(stageLine('saving', f.stages.saving)).toBe('Saving failed')
    expect(fileOutcome(f)).toBe('failed')
    expect(stageLine('received', f.stages.received)).toBe('Receive file')
  })
})
