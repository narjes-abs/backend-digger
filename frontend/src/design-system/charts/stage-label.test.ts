import { describe, expect, it } from 'vitest'
import { fitLabel } from './stage-label'

describe('fitLabel', () => {
  it('keeps a short label on one line', () => {
    expect(fitLabel('Writing the answer', 200)).toEqual(['Writing the answer'])
  })
  it('wraps a long label on a word boundary into two lines', () => {
    expect(fitLabel('Searching the knowledge base', 120)).toEqual(['Searching the', 'knowledge base'])
  })
  it('ends the second line with an ellipsis when it still does not fit', () => {
    const [a, b] = fitLabel('Understanding your question about orders', 90)
    expect(a).toBe('Understanding')
    expect(b.endsWith('…')).toBe(true)
    expect(b.length).toBeLessThanOrEqual(13)
  })
  it('cuts a single word that is wider than the box', () => {
    expect(fitLabel('Supercalifragilistic', 60)).toEqual(['Supercal…'])
  })
})
