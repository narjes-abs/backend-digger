import { describe, expect, it } from 'vitest'
import { worstArea } from './logic'

describe('worstArea', () => {
  it('names the worst area and the clean ones', () => {
    const rows = [{ area: 'api', errors: 0, warnings: 0 }, { area: 'agent', errors: 3, warnings: 1 }, { area: 'ingest', errors: 3, warnings: 5 }]
    expect(worstArea(rows)).toBe('Most problems: ingest (3 errors, 5 warnings). Clean: api.')
  })
  it('is undefined when everything is clean or empty', () => {
    expect(worstArea([{ area: 'api', errors: 0, warnings: 0 }])).toBeUndefined()
    expect(worstArea([])).toBeUndefined()
  })
})
