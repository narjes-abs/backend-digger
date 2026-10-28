/** Page snapshot sent with every message: trimmed to a byte budget, plus its identity and chip label. */
import type { PageSnapshot } from '../../../api/assistant-types'

export const MAX_CONTEXT_BYTES = 4096

export function byteSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? '').length
}

function shrink(value: unknown, maxItems: number, maxText: number): unknown {
  if (typeof value === 'string') return value.length > maxText ? `${value.slice(0, Math.max(1, maxText - 1))}…` : value
  if (Array.isArray(value)) {
    const kept = value.slice(0, maxItems).map((v) => shrink(v, maxItems, maxText))
    if (value.length > maxItems) kept.push(`…${value.length - maxItems} more`)
    return kept
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shrink(v, maxItems, maxText)]))
  }
  return value
}

/** Makes `context` fit in `maxBytes` of JSON: trims long arrays and strings step by step, then drops trailing keys. */
export function trimContext(context: Record<string, unknown> | undefined, maxBytes = MAX_CONTEXT_BYTES): Record<string, unknown> {
  let current: Record<string, unknown>
  try {
    current = JSON.parse(JSON.stringify(context ?? {})) as Record<string, unknown>
  } catch {
    return {}
  }
  if (byteSize(current) <= maxBytes) return current
  for (const [items, text] of [[20, 300], [10, 200], [5, 120], [3, 80], [1, 60]] as const) {
    current = shrink(current, items, text) as Record<string, unknown>
    if (byteSize(current) <= maxBytes) return current
  }
  const keys = Object.keys(current)
  while (keys.length > 0 && byteSize(current) > maxBytes) delete current[keys.pop() as string]
  return current
}

const ENVELOPE_BYTES = 100
export const MAX_TARGETS = 40

/** The snapshot sent with every message: the whole page object stays within `maxBytes`. `extra` (e.g. the visible targets) is kept whole and reserved first. */
export function buildSnapshot(parts: PageSnapshot, maxBytes = MAX_CONTEXT_BYTES, extra: Record<string, unknown> = {}): PageSnapshot {
  const head = { ...parts, context: {} }
  const room = Math.max(0, maxBytes - byteSize(head) - byteSize(extra) - ENVELOPE_BYTES)
  return { ...parts, context: { ...trimContext(parts.context, room), ...extra } }
}

/** Identity of what is on screen; the badge shows when this differs from the one at the last message. */
export function snapshotKey(s: PageSnapshot): string {
  return JSON.stringify([s.module, s.tab, s.context])
}

/** "Context: Evaluation › Compare (A/B)"; the tab part is left out when the page has no title of its own. */
export function contextLabel(moduleLabel: string, pageTitle?: string): string {
  const t = pageTitle?.trim()
  return t && t !== moduleLabel ? `Context: ${moduleLabel} › ${t}` : `Context: ${moduleLabel}`
}
