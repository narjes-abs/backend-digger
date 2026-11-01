import { describe, expect, it } from 'vitest'
import type { DupDoc } from './duplicate-rule'
import { baseName, buildApplyPlan, dupPercent, isFullDup, pairLabels, planTotals, selectSuggested, shortPath, sortDupDocs, suggestedAction } from './dup-list'
import type { DocRef } from './dup-list'

const d = (id: string, of: string, share: number, chunks = 10, dir = 'x/'): DupDoc => ({ docId: id, docName: `${dir}${id}.md`, dupShare: share, of: `${dir}${of}.md`, ofId: of, chunks })
const REFS: Record<string, DocRef> = Object.fromEntries(['a', 'b', 'c', 'e', 'm', 'n'].map((id, i) => [id, { id, name: `x/${id}.md`, chunks: 10 + i }]))
const lookup = (id: string) => REFS[id]

describe('dup list logic', () => {
  it('knows a full duplicate and never rounds 99.6% up to 100', () => {
    expect(isFullDup(d('a', 'b', 1))).toBe(true)
    expect(isFullDup(d('a', 'b', 0.9))).toBe(false)
    expect(dupPercent(d('a', 'b', 0.996, 300))).toBe(99)
    expect(dupPercent(d('a', 'b', 0.904))).toBe(90)
  })
  it('sorts 100% first, then lower, then by name', () => {
    const list = [d('z', 'q', 0.9), d('b', 'a', 1), d('a', 'b', 1), d('m', 'n', 0.95)]
    expect(sortDupDocs(list).map((x) => x.docId)).toEqual(['a', 'b', 'm', 'z'])
  })
  it('shows file name and folder, shortened, and tells same-named files apart', () => {
    expect(baseName('paypal/v2/x.md')).toBe('x.md')
    expect(shortPath('signer-generator/specs/ais/tpp_banking_api_ais.json')).toBe('signer-generator/…/tpp_banking_api_ais.json')
    expect(shortPath('a/x.json')).toBe('a/x.json')
    expect(shortPath('x.json')).toBe('x.json')
    expect(pairLabels('a/specs/ais/t.json', 'b/specs/ais/t.json')).toEqual(['a/…/t.json', 'b/…/t.json'])
    expect(pairLabels('a/s1/ais/t.json', 'a/s2/ais/t.json')).toEqual(['a/s1/ais/t.json', 'a/s2/ais/t.json'])
    expect(pairLabels('a/s1/x/t.json', 'a/s2/y/t.json')).toEqual(['…/x/t.json', '…/y/t.json'])
  })
  it('suggests remove for 100% and merge (more chunks kept) for partial rows', () => {
    const rm = suggestedAction(d('a', 'b', 1), lookup)
    expect(rm).toMatchObject({ kind: 'remove', drop: { id: 'a' }, uniqueLost: 0 })
    const mg = suggestedAction(d('a', 'b', 0.9), lookup) // a has 10 chunks, b 11
    expect(mg).toMatchObject({ kind: 'merge', keep: { id: 'b' }, drop: { id: 'a' } })
    expect(suggestedAction(d('b', 'a', 0.9), lookup)).toMatchObject({ kind: 'merge', keep: { id: 'b' }, drop: { id: 'a' } })
    expect(suggestedAction(d('zz', 'a', 1), lookup)).toBeUndefined()
  })
  it('select all covers every row kind and takes one row per pair (the drop side for a merge)', () => {
    const sorted = sortDupDocs([d('a', 'b', 1), d('b', 'a', 1), d('c', 'e', 1), d('m', 'n', 0.9), d('n', 'm', 0.9)])
    // pairs: a|b (remove a), c|e (remove c), m|n (n has more chunks and is kept, so the drop row is m)
    expect([...selectSuggested(sorted, lookup)].sort()).toEqual(['a', 'c', 'm'])
  })
  it('applies a pair once and warns when both sides are ticked by hand', () => {
    const plan = buildApplyPlan(sortDupDocs([d('a', 'b', 1), d('b', 'a', 1)]), lookup)
    expect(plan.actions).toHaveLength(1)
    expect(plan.warnings).toHaveLength(1)
  })
  it('skips an action on a document an earlier action removed, and totals the plan', () => {
    const rows = sortDupDocs([d('a', 'b', 1), d('c', 'a', 1), d('m', 'n', 0.9)])
    const plan = buildApplyPlan(rows, lookup)
    expect(plan.actions.map((a) => a.kind)).toEqual(['remove', 'merge'])
    expect(plan.skipped).toEqual([{ name: 'x/c.md', reason: 'a document in it is already handled by an earlier action' }])
    expect(planTotals(plan)).toEqual({ removals: 1, removalChunks: 10, uniqueLost: 0, merges: 1 })
  })
})
