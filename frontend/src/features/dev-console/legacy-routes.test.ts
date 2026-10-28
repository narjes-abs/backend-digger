import { describe, expect, it } from 'vitest'
import { legacyReportsTarget, legacyVectorsTarget } from './legacy-routes'
import { linkTarget } from './registry'

describe('legacyReportsTarget', () => {
  it('sends the report tabs to the Overview tabs and keeps the range', () => {
    expect(legacyReportsTarget('')).toBe('/dev/overview?tab=usage')
    expect(legacyReportsTarget('?tab=answers&range=30d')).toBe('/dev/overview?tab=answers&range=30d')
    expect(legacyReportsTarget('?tab=gaps')).toBe('/dev/overview?tab=gaps')
  })
  it('sends errors to Logs and freshness to Data sources', () => {
    expect(legacyReportsTarget('?tab=errors&range=7d')).toBe('/dev/logs?range=7d')
    expect(legacyReportsTarget('?tab=errors')).toBe('/dev/logs')
    expect(legacyReportsTarget('?tab=freshness&range=7d')).toBe('/dev/ingest')
  })
  it('ignores an unknown tab or range', () => {
    expect(legacyReportsTarget('?tab=nope&range=1y')).toBe('/dev/overview?tab=usage')
  })
})

describe('legacyVectorsTarget', () => {
  it('sends the old Vector map to the Data sources page and keeps the focus', () => {
    expect(legacyVectorsTarget('')).toBe('/dev/ingest')
    expect(legacyVectorsTarget('?focus=doc%231')).toBe('/dev/ingest?focus=doc%231')
  })
})

describe('linkTarget', () => {
  it('sends a legacy vectors link to Data sources', () => {
    expect(linkTarget('vectors')).toEqual({ to: '/dev/ingest', label: 'Data sources' })
  })
  it('labels legacy reports links by the Overview sub-tab', () => {
    expect(linkTarget('reports', { kpiId: 'median_answer_ms' })).toEqual({ to: '/dev/overview?tab=answers', label: 'Answers' })
    expect(linkTarget('reports', { kpiId: 'cost_week' })).toEqual({ to: '/dev/overview?tab=usage', label: 'Usage' })
    expect(linkTarget('reports', { text: 'Top missing API: refund' })).toEqual({ to: '/dev/overview?tab=gaps', label: 'API gaps' })
    expect(linkTarget('logs')).toEqual({ to: '/dev/logs', label: 'Logs' })
  })
})
