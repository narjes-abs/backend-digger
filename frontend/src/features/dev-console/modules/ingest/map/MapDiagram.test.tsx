import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { VectorMap, VectorPoint } from '../../../../../api/dev-real'
import { MAX_POINTS } from './to-scatter'
import { MapDiagram } from './MapDiagram'

const pt = (i: number, source: string): VectorPoint => ({ id: `c${i}`, x: (i % 10) / 10, y: (i % 7) / 10, source, type: null, team: null, status: null, api_key: null, indexed_at: null, snippet: `s${i}` })
const mapOf = (points: VectorPoint[], duplicates: VectorMap['duplicates'] = []): VectorMap => ({ points, duplicates, explained: 0.5 })

describe('MapDiagram (mocked payload)', () => {
  const points = [pt(1, 'paypal/a.json'), pt(2, 'paypal/b.json'), pt(3, 'readme.md'), pt(4, 'psd2/c.tex')]
  const dupDocs = [{ docId: 'd3', docName: 'readme.md', dupShare: 0.9, of: 'paypal/a.json', ofId: 'd1', chunks: 1 }]

  it('renders the filter panel, the map, the status line and the duplicate documents with remove buttons', () => {
    const h = renderToStaticMarkup(
      <MapDiagram map={mapOf(points, [{ a: 'c1', b: 'c3', cosine: 0.99 }])} dupDocs={dupDocs} onRemoveDuplicate={() => undefined}
        flags={[{ file: 'psd2/c.tex', chunk_index: null, rule: 'long_base64' }]} failedSources={new Set<string>()} running newCount={2} />,
    )
    expect(h).toContain('aria-label="Map filters"')
    expect(h).toContain('paypal (2)')
    expect(h).toContain('top-level files (1)')
    expect(h).toContain('duplicate (2)')
    expect(h).toContain('flagged (1)')
    expect(h).toContain('failed (0)')
    expect(h).toContain('Chunk map: 4 points')
    expect(h).toContain('Ingesting: 2 new chunks so far')
    expect(h).toContain('aria-label="Remove duplicate readme.md"')
    expect(h).not.toContain('Showing')
  })
  it('disables the remove buttons while busy', () => {
    const h = renderToStaticMarkup(<MapDiagram map={mapOf(points, [{ a: 'c1', b: 'c3', cosine: 0.99 }])} dupDocs={dupDocs} onRemoveDuplicate={() => undefined} busy />)
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Remove duplicate readme.md"/)
  })
  it('selects the focused chunk (detail panel is shown after the effect, so the static markup starts with the empty hint)', () => {
    const h = renderToStaticMarkup(<MapDiagram map={mapOf(points)} focus="c2" />)
    expect(h).toContain('Click a dot to see')
  })
  it('says how many chunks are shown when it samples', () => {
    const many = Array.from({ length: MAX_POINTS + 10 }, (_, i) => pt(i, `f/d${i % 40}.json`))
    const h = renderToStaticMarkup(<MapDiagram map={mapOf(many)} />)
    expect(h).toContain('Showing 5,000 of 5,010 chunks')
  })
})
