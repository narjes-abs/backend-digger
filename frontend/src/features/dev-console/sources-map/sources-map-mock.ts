/** Sample data for the Sources map demo when the backend is offline: five sources, each a cluster on the map. Deterministic. */
import type { VectorMap, VectorPoint } from '../../../api/dev-real'
import type { LiveSource } from '../modules/ingest/ingest-logic'
import type { HitRow } from './sources-map-logic'

const SPEC: Array<{ name: string; status: LiveSource['status']; cx: number; cy: number; n: number; failed?: number }> = [
  { name: 'refund-policy.md', status: 'indexed', cx: -0.55, cy: 0.45, n: 14 },
  { name: 'checkout-api.json', status: 'indexed', cx: 0.5, cy: 0.5, n: 18 },
  { name: 'error-codes.txt', status: 'stale', cx: 0.4, cy: -0.5, n: 10 },
  { name: 'onboarding-guide.pdf', status: 'indexing', cx: -0.5, cy: -0.45, n: 9 },
  { name: 'pricing-faq.md', status: 'failed', cx: 0, cy: 0.02, n: 6, failed: 2 },
]

/** Small repeatable pseudo-random generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function mockSources(): LiveSource[] {
  return SPEC.map((s, i) => ({
    id: `src-${i + 1}`, kind: 'file', name: s.name, documents: 1, chunks: s.n, failed: s.failed ?? 0, stale_docs: s.status === 'stale' ? 1 : 0,
    stale: s.status === 'stale', status: s.status, last_indexed: '2026-10-20T09:00:00Z',
  }))
}

export function mockMap(): VectorMap {
  const rand = rng(7)
  const points: VectorPoint[] = []
  for (const s of SPEC) {
    for (let i = 0; i < s.n; i++) {
      points.push({
        id: `${s.name}#${i + 1}`, x: s.cx + (rand() - 0.5) * 0.45, y: s.cy + (rand() - 0.5) * 0.45,
        source: s.name, type: null, team: null, status: null, api_key: null, indexed_at: '2026-10-20T09:00:00Z',
        snippet: `Sample passage ${i + 1} of ${s.name}`,
      })
    }
  }
  return { points, duplicates: [], explained: 0.6 }
}

/** Fake question search: no model is called. Ranks sample points by shared words with the question. */
export function mockSearch(question: string, points: VectorPoint[], k = 5): HitRow[] {
  const words = question.toLowerCase().split(/\W+/).filter(Boolean)
  return points
    .map((p) => ({ p, hits: words.filter((w) => (p.source ?? '').toLowerCase().includes(w)).length }))
    .sort((a, b) => b.hits - a.hits || a.p.id.localeCompare(b.p.id))
    .slice(0, k)
    .map(({ p, hits }, i) => ({ id: p.id, rank: i + 1, score: Math.max(0.2, 0.9 - i * 0.1 + hits * 0.02), source: p.source ?? p.id }))
}
