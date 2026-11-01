import { describe, expect, it } from 'vitest'
import { flaggedPanelOpen, ruleLabel, sortFlags } from './flagged-list'

describe('flagged list logic', () => {
  it('sorts by rule, then file, then chunk', () => {
    const f = (file: string, rule: string, chunk_index: number | null) => ({ file, rule, chunk_index })
    const out = sortFlags([f('b.md', 'long_base64', 1), f('a.md', 'instruction_override', 5), f('a.md', 'long_base64', 3), f('a.md', 'long_base64', 2)])
    expect(out.map((x) => `${x.rule}:${x.file}:${x.chunk_index}`)).toEqual(['instruction_override:a.md:5', 'long_base64:a.md:2', 'long_base64:a.md:3', 'long_base64:b.md:1'])
  })
  it('labels a rule in words', () => { expect(ruleLabel('hidden_unicode')).toBe('hidden unicode') })
  it('the panel follows the flagged chip: open when all chips are on or flagged is on', () => {
    expect(flaggedPanelOpen(null)).toBe(true)
    expect(flaggedPanelOpen(new Set(['failed', 'flagged']))).toBe(true)
    expect(flaggedPanelOpen(new Set(['failed']))).toBe(false)
    expect(flaggedPanelOpen(new Set())).toBe(false)
  })
})
