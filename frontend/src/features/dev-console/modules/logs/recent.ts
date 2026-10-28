/** Search history of the Logs page: the last few distinct queries, kept in the browser. */
const RECENT_KEY = 'backend-digger-dev-logs-recent'
const RECENT_MAX = 8

export function pushRecent(list: string[], q: string): string[] {
  const t = q.trim()
  if (!t) return list
  return [t, ...list.filter((x) => x !== t)].slice(0, RECENT_MAX)
}

export function loadRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch { return [] }
}

export function saveRecent(list: string[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch { /* private mode: history is optional */ }
}
