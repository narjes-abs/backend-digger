import { describe, expect, it } from 'vitest'
import { parseIngestTab } from './ingest-tabs'

describe('parseIngestTab', () => {
  it('accepts the three tabs', () => {
    for (const t of ['overview', 'documents', 'failures'] as const) expect(parseIngestTab(t)).toBe(t)
  })
  it('treats the former map tab as the overview', () => {
    expect(parseIngestTab('map')).toBe('overview')
  })
  it('falls back to overview', () => {
    expect(parseIngestTab(null)).toBe('overview')
    expect(parseIngestTab('')).toBe('overview')
    expect(parseIngestTab('vectors')).toBe('overview')
    expect(parseIngestTab('MAP')).toBe('overview')
  })
})
