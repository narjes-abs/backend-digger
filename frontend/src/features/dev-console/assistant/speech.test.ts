import { describe, expect, it } from 'vitest'
import { speakable, takeSentences } from './speech'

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
