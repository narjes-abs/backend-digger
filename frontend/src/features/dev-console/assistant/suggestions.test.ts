import { describe, expect, it } from 'vitest'
import { suggestionsFor } from './suggestions'

describe('suggestions', () => {
  it('prefers follow-ups, else three static per module', () => {
    expect(suggestionsFor('logs', ['x'])).toEqual(['x'])
    for (const m of ['overview', 'ingest', 'pipeline', 'testlab', 'evaluation', 'logs', 'diagrams']) expect(suggestionsFor(m)).toHaveLength(3)
    expect(suggestionsFor('unknown')).toHaveLength(3)
  })
})
