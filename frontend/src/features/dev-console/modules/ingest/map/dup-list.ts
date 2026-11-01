import type { DupDoc } from './duplicate-rule'
import { uniqueChunks } from './duplicate-rule'

/** A 100% duplicate: removing it loses no chunk. */
export const isFullDup = (d: DupDoc): boolean => uniqueChunks(d) === 0

/** The percentage shown in a row: 100 only when nothing would be lost, else rounded down so "99%" never reads as "100%". */
export const dupPercent = (d: DupDoc): number => (isFullDup(d) ? 100 : Math.min(99, Math.floor(d.dupShare * 100)))

/** The last part of a path: `paypal/Release_notes_12.0.md` -> `Release_notes_12.0.md`. */
export const baseName = (path: string): string => path.split('/').filter(Boolean).pop() ?? path

const parts = (path: string) => path.split('/').filter(Boolean)

/** File name with its folder, shortened: `a/b/c/x.json` -> `a/…/x.json`; `a/x.json` and `x.json` stay as they are. */
export function shortPath(path: string): string {
  const p = parts(path)
  return p.length <= 2 ? p.join('/') : `${p[0]}/…/${p[p.length - 1]}`
}

/** Labels for the two sides of a row. When both read the same, the nearest folder is shown instead of the first, then the full paths. */
export function pairLabels(a: string, b: string): [string, string] {
  const first: [string, string] = [shortPath(a), shortPath(b)]
  if (first[0] !== first[1]) return first
  const near = (p: string) => { const s = parts(p); return s.length <= 2 ? s.join('/') : `…/${s.slice(-2).join('/')}` }
  const second: [string, string] = [near(a), near(b)]
  return second[0] !== second[1] ? second : [a, b]
}

/** 100% first, then lower, then by name (same percentage). */
export function sortDupDocs(list: readonly DupDoc[]): DupDoc[] {
  return [...list].sort((a, b) => dupPercent(b) - dupPercent(a) || b.dupShare - a.dupShare || a.docName.localeCompare(b.docName))
}

const pairKey = (d: DupDoc) => [d.docId, d.ofId].sort().join('|')

export interface DocRef { id: string; name: string; chunks: number }

/** What "Apply suggested" does for one row: remove a 100% copy, or merge a partial overlap (the document with more chunks is kept). */
export type DupAction =
  | { kind: 'remove'; row: DupDoc; drop: DocRef; uniqueLost: number }
  | { kind: 'merge'; row: DupDoc; keep: DocRef; drop: DocRef }

export function suggestedAction(row: DupDoc, lookup: (id: string) => DocRef | undefined): DupAction | undefined {
  const a = lookup(row.docId)
  if (!a) return undefined
  if (isFullDup(row)) return { kind: 'remove', row, drop: a, uniqueLost: uniqueChunks(row) }
  const b = lookup(row.ofId)
  if (!b) return undefined
  const keep = a.chunks > b.chunks ? a : b // the same default as the Merge dialog
  return { kind: 'merge', row, keep, drop: keep === a ? b : a }
}

/** "Select all": one row per pair (listed twice when both sides qualify), so a pair is never double-processed. For a merge it is the row of the document that is dropped. */
export function selectSuggested(sorted: readonly DupDoc[], lookup: (id: string) => DocRef | undefined): Set<string> {
  const groups = new Map<string, DupDoc[]>()
  for (const d of sorted) groups.set(pairKey(d), [...(groups.get(pairKey(d)) ?? []), d])
  const picked = new Set<string>()
  for (const rows of groups.values()) {
    const dropId = suggestedAction(rows[0], lookup)?.drop.id
    picked.add((rows.find((r) => r.docId === dropId) ?? rows[0]).docId)
  }
  return picked
}

export interface ApplyPlan {
  actions: DupAction[]
  /** rows that cannot run, with the reason */
  skipped: Array<{ name: string; reason: string }>
  /** e.g. both copies of a pair ticked by hand: only one is applied */
  warnings: string[]
}

/** The actions for the ticked rows, in list order. A pair ticked twice is applied once; an action touching a document an earlier action already removed is skipped. */
export function buildApplyPlan(rows: readonly DupDoc[], lookup: (id: string) => DocRef | undefined): ApplyPlan {
  const plan: ApplyPlan = { actions: [], skipped: [], warnings: [] }
  const pairs = new Set<string>()
  const gone = new Set<string>()
  for (const row of rows) {
    const k = pairKey(row)
    if (pairs.has(k)) {
      plan.warnings.push(`Both ${shortPath(row.docName)} and ${shortPath(row.of)} are ticked: they are one pair, so it is applied once.`)
      continue
    }
    pairs.add(k)
    const action = suggestedAction(row, lookup)
    if (!action) { plan.skipped.push({ name: shortPath(row.docName), reason: 'document not found' }); continue }
    const ids = action.kind === 'merge' ? [action.drop.id, action.keep.id] : [action.drop.id, row.ofId]
    if (ids.some((id) => gone.has(id))) { plan.skipped.push({ name: shortPath(row.docName), reason: 'a document in it is already handled by an earlier action' }); continue }
    plan.actions.push(action)
    gone.add(action.drop.id)
  }
  return plan
}

export function planTotals(plan: ApplyPlan) {
  const removals = plan.actions.filter((a): a is Extract<DupAction, { kind: 'remove' }> => a.kind === 'remove')
  return {
    removals: removals.length,
    removalChunks: removals.reduce((n, a) => n + a.drop.chunks, 0),
    uniqueLost: removals.reduce((n, a) => n + a.uniqueLost, 0),
    merges: plan.actions.length - removals.length,
  }
}
