import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { chunkDups, chunkPlan, chunkPlanSize, isExactChunk } from './chunk-dups'
import { duplicateDocs } from './duplicate-rule'
import { visibleDuplicates } from './duplicate-rows'
import { duplicateChunkIds } from './to-scatter'

/**
 * Re-runnable proof on real data: how many duplicates does the Data sources screen show, and do its numbers agree?
 *
 *   DUP_MAP_JSON=<copy of data/db/chroma-map.json, or a saved GET /vectors/map reply> npx vitest run duplicate-report
 *   (add DUP_REPORT_OUT=<file> to also write the figures as JSON)
 *
 * Skipped when DUP_MAP_JSON is not set. It only reads; point it at a COPY of the data, not at the live folder.
 */
const path = process.env.DUP_MAP_JSON
describe.skipIf(!path)('duplicate counts on a real map', () => {
  it('prints the figures and checks they agree', () => {
    const m = JSON.parse(readFileSync(path!, 'utf8')) as { points: Array<{ id: string; source: string | null }>; duplicates: Array<{ a: string; b: string; cosine: number }> }
    const map = m as Parameters<typeof chunkDups>[0]
    const sourceOf = new Map(m.points.map((p) => [p.id, p.source]))
    const names = [...new Set(m.points.map((p) => p.source).filter((s): s is string => !!s))]
    const docs = names.map((name, i) => ({ id: `doc${i}`, name }))
    const dupDocs = duplicateDocs(map.points, map.duplicates, docs)
    const rows = chunkDups(map, dupDocs)
    const all = visibleDuplicates(dupDocs, rows)
    const plan = chunkPlan(rows)
    const crossPairs = m.duplicates.filter((d) => sourceOf.get(d.a) !== sourceOf.get(d.b))
    const withCopy = duplicateChunkIds(map).size
    const stay = withCopy - rows.length // the chunks with a near-copy that no row removes
    const dropped = new Set(rows.map((r) => r.dropId))
    const figures = {
      chunks_on_map: m.points.length,
      pairs_in_map: m.duplicates.length,
      pairs_across_documents: crossPairs.length,
      chunks_with_a_near_copy_in_another_document: withCopy,
      duplicate_documents: dupDocs.length,
      list_rows_chunks: rows.length,
      list_rows_total_heading_tile: all.total,
      apply_all: { remove: plan.remove.length, merge: plan.merge.length, total: chunkPlanSize(plan) },
      exact_rows: rows.filter(isExactChunk).length,
      chunks_that_stay_as_the_kept_copy: stay,
    }
    if (process.env.DUP_REPORT_OUT) writeFileSync(process.env.DUP_REPORT_OUT, JSON.stringify(figures, null, 2))
    process.stdout.write(`\n${JSON.stringify(figures, null, 2)}\n`)
    expect(chunkPlanSize(plan)).toBe(rows.length)
    expect(all.total).toBe(dupDocs.length + rows.length)
    expect(rows.every((r) => !dropped.has(r.keepId))).toBe(true) // a kept copy is never removed by another row
    if (dupDocs.length === 0) expect(stay).toBeGreaterThanOrEqual(new Set(rows.map((r) => r.keepId)).size)
  })
})
