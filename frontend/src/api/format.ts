/** Shared display formatters. Each takes the text shown for an unknown value, so every screen keeps its own dash. */

/** "850 ms", "1.2 s". */
export function formatMs(ms: number | null | undefined, unknown = '–'): string {
  if (ms === null || ms === undefined) return unknown
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

/** "$0.0012" under one cent, else "$0.25". */
export function formatCost(usd: number | null | undefined, unknown = '–'): string {
  if (usd === null || usd === undefined) return unknown
  return usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
}

/** A 0-1 ratio as a whole percent: "83%". */
export function formatRatio(v: number | null | undefined, unknown = '–'): string {
  return v === null || v === undefined ? unknown : `${Math.round(v * 100)}%`
}

/** A value already in percent, one decimal: "79.7%". */
export function formatPercent(p: number | null | undefined, unknown = '-'): string {
  return p === null || p === undefined ? unknown : `${p.toFixed(1)}%`
}

/** A share already in percent, no ".0" for whole numbers: "20%", "12.5%". */
export function formatShare(p: number): string {
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`
}

/** A score or metric to two decimals: "0.83". NaN counts as unknown. */
export function formatScore(v: number | null | undefined, unknown = '–'): string {
  return v === null || v === undefined || Number.isNaN(v) ? unknown : v.toFixed(2)
}

/** A count with thousands separators: "56,687". */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

/** Chart name of a model: "openai/gpt-5-mini" -> "gpt-5-mini"; the selector keeps its prefix: "jev/openai/gpt-5-mini" -> "jev/gpt-5-mini". */
export function shortModel(id: string): string {
  const [head, ...rest] = id.split('/')
  return head === 'jev' && rest.length ? `jev/${shortModel(rest.join('/'))}` : id.split('/').pop() || id
}
