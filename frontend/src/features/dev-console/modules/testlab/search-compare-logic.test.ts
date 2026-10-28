import { describe, expect, it } from 'vitest'
import type { RetrievalHit, SearchReport } from '../../../../api/dev-real'
import { buildRequest, contributionText, initialMode, initialModes, noGoodMatch, parseHistory, parseModes, pushHistory, shownMode } from './search-compare-logic'

const hit = (id: string, score: number, extra: Partial<RetrievalHit> = {}): RetrievalHit =>
  ({ id, source: `${id}.json`, location: '', snippet: '', metadata: {}, raw_score: score, score, rank: 1, contributions: {}, ...extra })
const report = (hits: SearchReport['hits'], ms: Record<string, number>, extra: Partial<SearchReport['summary']> = {}): SearchReport => ({
  query: 'q', modes: Object.keys(hits), k: 5, filters: {}, hits, overlap: [], ms,
  summary: { hits_per_mode: {}, overlap_count: 0, fastest_mode: null, top_source_per_mode: {}, ...extra },
})

describe('helpers', () => {
  it('noGoodMatch reads the optional flag', () => {
    expect(noGoodMatch(report({}, {}))).toBe(false)
    expect(noGoodMatch(report({}, {}, { no_good_match: true }))).toBe(true)
  })
  it('shownMode is the mode the report ran in', () => {
    expect(shownMode(report({ keyword: [hit('a', 1)] }, {}))).toBe('keyword')
    expect(shownMode(report({}, {}))).toBeNull()
  })
  it('contributionText', () => {
    expect(contributionText(hit('a', 1, { contributions: { semantic: 2, keyword: 1 } }))).toBe('from semantic #2, keyword #1')
    expect(contributionText(hit('a', 1))).toBe('')
  })
  it('buildRequest trims and drops empty filters', () => {
    const b = buildRequest('  hi ', ['hybrid', 'semantic'], 5, { team: ' pay ', status: '', method: undefined })
    expect(b).toEqual({ query: 'hi', modes: ['semantic', 'hybrid'], k: 5, filters: { team: 'pay' } })
    expect(buildRequest('x', ['keyword'], 3, {}).filters).toBeUndefined()
  })
  it('initialModes turns every enabled mode on', () => {
    const cfg = (modes: string[]) => ({ modes, default_mode: 'hybrid', k: 5, fusion_weight: 0.5 })
    expect(initialModes(undefined)).toEqual(['semantic', 'keyword', 'hybrid'])
    expect(initialModes(cfg(['semantic', 'keyword', 'hybrid']))).toEqual(['semantic', 'keyword', 'hybrid'])
    expect(initialModes(cfg(['semantic', 'keyword']))).toEqual(['semantic', 'keyword'])
  })
  it('initialModes restores the saved selection within the enabled modes', () => {
    const cfg = { modes: ['semantic', 'keyword', 'hybrid'], default_mode: 'hybrid', k: 5, fusion_weight: 0.5 }
    expect(initialModes(cfg, ['keyword'])).toEqual(['keyword'])
    expect(initialModes({ ...cfg, modes: ['semantic', 'hybrid'] }, ['keyword'])).toEqual(['semantic', 'hybrid'])
    expect(initialModes(cfg, [])).toEqual(['semantic', 'keyword', 'hybrid'])
  })
  it('parseModes survives bad data', () => {
    expect(parseModes(null)).toEqual([])
    expect(parseModes('{oops')).toEqual([])
    expect(parseModes('["keyword","x",3]')).toEqual(['keyword'])
  })
  it('history keeps 5, newest first, no duplicates', () => {
    let h: string[] = []
    for (const q of ['a', 'b', 'c', 'd', 'e', 'f', 'c']) h = pushHistory(h, q)
    expect(h).toEqual(['c', 'f', 'e', 'd', 'b'])
    expect(pushHistory(h, '   ')).toBe(h)
  })
  it('parseHistory survives bad data', () => {
    expect(parseHistory(null)).toEqual([])
    expect(parseHistory('{oops')).toEqual([])
    expect(parseHistory('[1,"x",""]')).toEqual(['x'])
  })
})

describe('initialMode', () => {
  const cfg = { modes: ['semantic', 'keyword', 'hybrid'] } as never
  it('picks exactly one mode: the saved one, else hybrid, else the first allowed', () => {
    expect(initialMode(undefined)).toBe('hybrid')
    expect(initialMode(cfg, ['keyword'])).toBe('keyword')
    expect(initialMode({ modes: ['semantic', 'keyword'] } as never)).toBe('semantic')
  })
})
