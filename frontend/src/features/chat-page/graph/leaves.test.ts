import { describe, expect, it } from 'vitest'
import type { ResultData } from '../../../api/types'
import { buildLeaves, groupInfo, meterSegments } from './leaves'

let n = 0
function result(group: string, score: number, extra: Partial<ResultData> = {}): ResultData {
  n += 1
  return {
    id: `r${n}`,
    api_key: `GET /thing-${n}`,
    group,
    method: 'GET',
    path: `/thing-${n}`,
    title: `Thing ${n}`,
    score,
    match_reason: 'test',
    status: 'active',
    platforms: ['web'],
    evidence: [],
    ...extra,
  }
}

const suggestion = (enough_info: boolean) => ({ enough_info, why: 'because', near: [] as string[] })

describe('buildLeaves: grouping', () => {
  it('returns no leaves for no results', () => {
    expect(buildLeaves([])).toEqual([])
  })

  it('makes one leaf per group with count and ids', () => {
    const leaves = buildLeaves([
      result('swagger_postman', 0.9),
      result('swagger_postman', 0.7),
      result('git_scrape', 0.8),
    ])
    expect(leaves.map((l) => l.id)).toEqual(['leaf-swagger_postman', 'leaf-git_scrape'])
    expect(leaves[0]).toMatchObject({ kind: 'group', group: 'swagger_postman', count: 2, label: 'Swagger / Postman' })
    expect(leaves[1].count).toBe(1)
  })

  it('sorts results inside a leaf by score desc and reports bestScore', () => {
    const [leaf] = buildLeaves([result('docs', 0.3), result('docs', 0.8), result('docs', 0.5)])
    expect(leaf.results.map((r) => r.score)).toEqual([0.8, 0.5, 0.3])
    expect(leaf.bestScore).toBe(0.8)
  })
})

describe('buildLeaves: order', () => {
  it('orders leaves by best score desc', () => {
    const leaves = buildLeaves([result('docs', 0.4), result('git_scrape', 0.95), result('swagger_postman', 0.7)])
    expect(leaves.map((l) => l.group)).toEqual(['git_scrape', 'swagger_postman', 'docs'])
  })
})

describe('buildLeaves: suggested', () => {
  it('hides suggested when enough_info is false', () => {
    const leaves = buildLeaves([result('docs', 0.5), result('suggested', 0.99, { suggestion: suggestion(false) })])
    expect(leaves.map((l) => l.group)).toEqual(['docs'])
  })

  it('hides suggested when there is no suggestion object', () => {
    expect(buildLeaves([result('suggested', 0.9)])).toEqual([])
  })

  it('shows suggested last, even with the best score, when enough_info is true', () => {
    const leaves = buildLeaves([
      result('suggested', 0.99, { suggestion: suggestion(true) }),
      result('docs', 0.5),
      result('git_scrape', 0.6),
    ])
    expect(leaves.map((l) => l.group)).toEqual(['git_scrape', 'docs', 'suggested'])
  })

  it('shows only a suggested leaf when nothing else was found', () => {
    const leaves = buildLeaves([result('suggested', 0.5, { suggestion: suggestion(true) })])
    expect(leaves).toHaveLength(1)
    expect(leaves[0].id).toBe('leaf-suggested')
  })
})

describe('buildLeaves: fold', () => {
  const many = () => [
    result('a', 0.9),
    result('b', 0.8),
    result('c', 0.7),
    result('d', 0.6),
    result('e', 0.5),
    result('e', 0.45),
    result('f', 0.4),
  ]

  it('does not fold when leaves <= max', () => {
    const leaves = buildLeaves(many().slice(0, 5))
    expect(leaves).toHaveLength(5)
    expect(leaves.some((l) => l.kind === 'other')).toBe(false)
  })

  it('keeps max-1 leaves and folds the rest into one other leaf', () => {
    const leaves = buildLeaves(many(), 5)
    expect(leaves).toHaveLength(5)
    expect(leaves.slice(0, 4).map((l) => l.group)).toEqual(['a', 'b', 'c', 'd'])
    const other = leaves[4]
    expect(other).toMatchObject({ id: 'leaf-other', kind: 'other', group: null, count: 3, label: '+3 other' })
    expect(other.results.map((r) => r.group)).toEqual(['e', 'e', 'f'])
    expect(other.bestScore).toBe(0.5)
  })

  it('respects a custom max', () => {
    const leaves = buildLeaves(many(), 3)
    expect(leaves.map((l) => l.id)).toEqual(['leaf-a', 'leaf-b', 'leaf-other'])
    expect(leaves[2].count).toBe(5)
  })

  it('never folds the suggested leaf: it is 4th of 5, not inside other', () => {
    const rs = [
      result('a', 0.9), result('b', 0.8), result('c', 0.7), result('d', 0.6), result('e', 0.5), result('f', 0.4),
      result('suggested', 0.99, { suggestion: suggestion(true) }),
    ]
    const leaves = buildLeaves(rs, 5)
    expect(leaves.map((l) => l.id)).toEqual(['leaf-a', 'leaf-b', 'leaf-c', 'leaf-suggested', 'leaf-other'])
    expect(leaves[4].results.map((r) => r.group)).toEqual(['d', 'e', 'f'])
    expect(leaves[4].results.some((r) => r.group === 'suggested')).toBe(false)
  })

  it('carries conflict and deprecated flags into the fold', () => {
    const rs = many()
    rs[6] = { ...rs[6], conflict: 'versions differ', status: 'deprecated' }
    const other = buildLeaves(rs, 5)[4]
    expect(other.hasConflict).toBe(true)
    expect(other.hasDeprecated).toBe(true)
  })
})

describe('flags', () => {
  it('hasConflict and hasDeprecated are false by default', () => {
    const [leaf] = buildLeaves([result('docs', 0.5)])
    expect(leaf.hasConflict).toBe(false)
    expect(leaf.hasDeprecated).toBe(false)
  })

  it('detects a conflict and a deprecated API inside a leaf', () => {
    const [leaf] = buildLeaves([
      result('docs', 0.5),
      result('docs', 0.4, { conflict: 'v1 vs v2' }),
      result('docs', 0.3, { status: 'deprecated' }),
    ])
    expect(leaf.hasConflict).toBe(true)
    expect(leaf.hasDeprecated).toBe(true)
  })
})

describe('groupInfo', () => {
  it('knows the registered groups', () => {
    expect(groupInfo('swagger_postman').colorVar).toBe('var(--group-swagger)')
    expect(groupInfo('git_scrape').colorVar).toBe('var(--group-git)')
    expect(groupInfo('docs').colorVar).toBe('var(--group-docs)')
    expect(groupInfo('suggested').colorVar).toBe('var(--group-suggested)')
  })

  it('gives unknown kinds a neutral fallback with a readable label', () => {
    const info = groupInfo('service_mesh')
    expect(info.colorVar).toBe('var(--group-other)')
    expect(info.label).toBe('Service mesh')
    expect(info.icon.length).toBeGreaterThan(0)
  })

  it('uses the fallback label in a leaf for an unknown group', () => {
    const [leaf] = buildLeaves([result('wiki_pages', 0.5)])
    expect(leaf.label).toBe('Wiki pages')
  })
})

describe('meterSegments', () => {
  it('maps score thresholds to 0..3', () => {
    expect(meterSegments(0)).toBe(0)
    expect(meterSegments(0.29)).toBe(0)
    expect(meterSegments(0.3)).toBe(1)
    expect(meterSegments(0.54)).toBe(1)
    expect(meterSegments(0.55)).toBe(2)
    expect(meterSegments(0.79)).toBe(2)
    expect(meterSegments(0.8)).toBe(3)
    expect(meterSegments(1)).toBe(3)
  })

  it('clamps out-of-range and invalid scores', () => {
    expect(meterSegments(-1)).toBe(0)
    expect(meterSegments(7)).toBe(3)
    expect(meterSegments(Number.NaN)).toBe(0)
  })
})
