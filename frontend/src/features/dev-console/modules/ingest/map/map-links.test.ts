import { describe, expect, it } from 'vitest'
import { allLinks, degreeMap, isDuplicate, linkStyle, linksFor, nodeRadius, otherEnd, strength, visibleLinks } from './map-links'

const links = [{ a: 'a', b: 'b', cosine: 0.8 }, { a: 'a', b: 'c', cosine: 0.9 }, { a: 'c', b: 'd', cosine: 0.98 }]

describe('allLinks', () => {
  it('treats a missing neighbours list as empty and keeps duplicates', () => {
    expect(allLinks({ duplicates: [links[2]] })).toEqual([links[2]])
  })
  it('merges without repeating a pair, whichever way round', () => {
    expect(allLinks({ neighbours: [links[0], { a: 'd', b: 'c', cosine: 0.98 }], duplicates: [links[2]] })).toHaveLength(2)
  })
})
describe('degreeMap and linksFor', () => {
  it('counts links per chunk', () => { expect(degreeMap(links).get('a')).toBe(2); expect(degreeMap(links).get('d')).toBe(1) })
  it('returns the links of one chunk, strongest first', () => {
    expect(linksFor(links, 'c').map((l) => l.cosine)).toEqual([0.98, 0.9])
    expect(linksFor(links, null)).toEqual([])
    expect(otherEnd(links[1], 'c')).toBe('a')
  })
})
describe('visibleLinks', () => {
  it('draws none, the selection or all', () => {
    expect(visibleLinks(links, 'off', 'a')).toEqual([])
    expect(visibleLinks(links, 'selected', 'a')).toHaveLength(2)
    expect(visibleLinks(links, 'selected', null)).toEqual([])
    expect(visibleLinks(links, 'all', null)).toHaveLength(3)
  })
})
describe('strength and style', () => {
  it('maps cosine to 0..1', () => { expect(strength(0.2)).toBe(0); expect(strength(1)).toBe(1); expect(strength(0.7)).toBeCloseTo(0.5) })
  it('is stronger for a higher cosine, and fainter in All', () => {
    expect(linkStyle(0.9).opacity).toBeGreaterThan(linkStyle(0.5).opacity)
    expect(linkStyle(0.9).width).toBeGreaterThan(linkStyle(0.5).width)
    expect(linkStyle(0.9, true).opacity).toBeLessThan(linkStyle(0.9).opacity)
  })
  it('flags duplicates from 0.97', () => { expect(isDuplicate(0.97)).toBe(true); expect(isDuplicate(0.96)).toBe(false) })
})
describe('nodeRadius', () => {
  it('grows with links and is capped', () => { expect(nodeRadius(5, 0)).toBe(5); expect(nodeRadius(5, 4)).toBe(7); expect(nodeRadius(5, 100)).toBe(9) })
})
