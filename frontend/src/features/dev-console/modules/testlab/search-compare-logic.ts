import { ALL_MODES } from '../../../../api/dev-real'
import type { RetrievalConfig, RetrievalHit, RetrievalMode, SearchReport, SearchRequestBody } from '../../../../api/dev-real'

export const FILTER_KEYS = ['team', 'status', 'method'] as const
export type FilterKey = (typeof FILTER_KEYS)[number]
export const K_OPTIONS = [3, 5, 8, 10, 20]
export const HISTORY_KEY = 'search-compare-history'
export const MODES_KEY = 'search-compare-modes'
export const HISTORY_MAX = 5

export const MODE_LABEL: Record<RetrievalMode, string> = { semantic: 'Semantic', keyword: 'Keyword', hybrid: 'Hybrid' }
/** Colour tone per mode (chart token numbers). */
export const MODE_TONE: Record<RetrievalMode, 1 | 2 | 3> = { semantic: 1, keyword: 2, hybrid: 3 }

const isMode = (m: string): m is RetrievalMode => (ALL_MODES as string[]).includes(m)

/** Modes on at start: the owner's last selection (kept to the enabled modes), else every mode the backend config enables. */
export function initialModes(cfg: RetrievalConfig | undefined, saved: RetrievalMode[] = []): RetrievalMode[] {
  const enabled = cfg ? cfg.modes.filter(isMode) : []
  if (enabled.length === 0) return [...ALL_MODES]
  const keep = enabled.filter((m) => saved.includes(m))
  return keep.length > 0 ? keep : enabled
}

/** The one mode that is on at the start: the saved one when it is still allowed, else hybrid, else the first allowed. */
export function initialMode(cfg: RetrievalConfig | undefined, saved: RetrievalMode[] = []): RetrievalMode {
  const list = initialModes(cfg, saved)
  return (saved.length === 0 && list.includes('hybrid') ? 'hybrid' : list[0]) ?? 'hybrid'
}

export function parseModes(raw: string | null): RetrievalMode[] {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((m): m is RetrievalMode => typeof m === 'string' && isMode(m)) : []
  } catch { return [] }
}
export function loadModes(): RetrievalMode[] {
  try { return parseModes(localStorage.getItem(MODES_KEY)) } catch { return [] }
}
export function saveModes(list: RetrievalMode[]): void {
  try { localStorage.setItem(MODES_KEY, JSON.stringify(list)) } catch { /* storage unavailable: the selection stays in memory */ }
}

export function buildRequest(question: string, modes: RetrievalMode[], k: number, filters: Partial<Record<FilterKey, string>>): SearchRequestBody {
  const clean: Record<string, string> = {}
  for (const key of FILTER_KEYS) {
    const v = filters[key]?.trim()
    if (v) clean[key] = v
  }
  const body: SearchRequestBody = { query: question.trim(), modes: ALL_MODES.filter((m) => modes.includes(m)), k }
  if (Object.keys(clean).length > 0) body.filters = clean
  return body
}

export const reportModes = (r: SearchReport): RetrievalMode[] => r.modes.filter(isMode)
export const hitsOf = (r: SearchReport, m: RetrievalMode): RetrievalHit[] => r.hits[m] ?? []

/** The mode a report was run in (searches run one mode at a time); null for an empty report. */
export const shownMode = (r: SearchReport): RetrievalMode | null => reportModes(r)[0] ?? null

export function noGoodMatch(r: SearchReport): boolean {
  if (r.summary.no_good_match !== undefined) return r.summary.no_good_match
  return false
}

export function contributionText(h: RetrievalHit): string {
  const parts = Object.entries(h.contributions).map(([m, rank]) => `${m} #${rank}`)
  return parts.length > 0 ? `from ${parts.join(', ')}` : ''
}

export const scorePercent = (score: number) => Math.max(0, Math.min(100, score * 100))

export function pushHistory(list: string[], question: string): string[] {
  const q = question.trim()
  if (!q) return list
  return [q, ...list.filter((x) => x !== q)].slice(0, HISTORY_MAX)
}

export function parseHistory(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, HISTORY_MAX) : []
  } catch { return [] }
}

export function loadHistory(): string[] {
  try { return parseHistory(localStorage.getItem(HISTORY_KEY)) } catch { return [] }
}
export function saveHistory(list: string[]): void {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)) } catch { /* storage unavailable: history stays in memory */ }
}
