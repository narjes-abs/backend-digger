import type { ResultData } from '../../../api/types'

export interface GroupInfo {
  label: string
  icon: string
  colorVar: string
}

const REGISTRY: Record<string, GroupInfo> = {
  swagger_postman: { label: 'Swagger / Postman', icon: '{}', colorVar: 'var(--group-swagger)' },
  git_scrape: { label: 'Git repos', icon: '</>', colorVar: 'var(--group-git)' },
  docs: { label: 'Docs', icon: '¶', colorVar: 'var(--group-docs)' },
  suggested: { label: 'Suggested', icon: '+', colorVar: 'var(--group-suggested)' },
  confluence: { label: 'Confluence', icon: 'C', colorVar: 'var(--group-other)' },
  jira: { label: 'Jira', icon: 'J', colorVar: 'var(--group-other)' },
  service_catalog: { label: 'Service catalogue', icon: 'S', colorVar: 'var(--group-other)' },
}

function humanize(group: string): string {
  const text = group.replace(/[_-]+/g, ' ').trim()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Other'
}

export function groupInfo(group: string): GroupInfo {
  const known = Object.hasOwn(REGISTRY, group) ? REGISTRY[group] : undefined
  if (known) return known
  return { label: humanize(group), icon: '●', colorVar: 'var(--group-other)' }
}

export interface Leaf {
  id: string
  kind: 'group' | 'other' | 'placeholder'
  group: string | null
  label: string
  count: number
  results: ResultData[]
  bestScore: number
  hasConflict: boolean
  hasDeprecated: boolean
}

/** Static card for a feature that is not built yet: shown after the real leaves, never selectable. */
export const SCRAPER_PLACEHOLDER: Leaf = {
  id: 'leaf-scraper-placeholder',
  kind: 'placeholder',
  group: null,
  label: 'Scraper',
  count: 0,
  results: [],
  bestScore: 0,
  hasConflict: false,
  hasDeprecated: false,
}
export const SCRAPER_DESCRIPTION = 'Live scraping from different sources such as GitHub projects.'

function makeLeaf(id: string, kind: Leaf['kind'], group: string | null, label: string, results: ResultData[]): Leaf {
  const sorted = [...results].sort((a, b) => b.score - a.score)
  return {
    id,
    kind,
    group,
    label,
    count: sorted.length,
    results: sorted,
    bestScore: sorted.length ? sorted[0].score : 0,
    hasConflict: sorted.some((r) => Boolean(r.conflict)),
    hasDeprecated: sorted.some((r) => r.status === 'deprecated'),
  }
}

export function buildLeaves(results: ResultData[], max = 5): Leaf[] {
  const byGroup = new Map<string, ResultData[]>()
  for (const r of results) {
    const list = byGroup.get(r.group)
    if (list) list.push(r)
    else byGroup.set(r.group, [r])
  }

  const normal: Leaf[] = []
  let suggested: Leaf | null = null
  for (const [group, list] of byGroup) {
    if (group === 'suggested') {
      const usable = list.filter((r) => r.suggestion?.enough_info === true)
      if (usable.length) suggested = makeLeaf('leaf-suggested', 'group', group, groupInfo(group).label, usable)
      continue
    }
    normal.push(makeLeaf(`leaf-${group}`, 'group', group, groupInfo(group).label, list))
  }
  normal.sort((a, b) => b.bestScore - a.bestScore)

  const limit = Math.max(1, max)
  const total = normal.length + (suggested ? 1 : 0)
  if (total <= limit) return suggested ? [...normal, suggested] : normal

  // The suggested leaf is never folded: it keeps its slot, last before the fold.
  const keep = Math.max(0, limit - (suggested ? 2 : 1))
  const kept = normal.slice(0, keep)
  const rest = normal.slice(keep).flatMap((l) => l.results)
  const other = makeLeaf('leaf-other', 'other', null, `+${rest.length} other`, rest)
  return suggested ? [...kept, suggested, other] : [...kept, other]
}

export function meterSegments(score: number): 0 | 1 | 2 | 3 {
  if (!Number.isFinite(score)) return 0
  if (score >= 0.8) return 3
  if (score >= 0.55) return 2
  if (score >= 0.3) return 1
  return 0
}
