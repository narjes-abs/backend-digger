import type { ChunkFlag } from '../../../../../api/ingest-api'

/** `long_base64` -> `long base64` */
export const ruleLabel = (rule: string): string => rule.replace(/_/g, ' ')

/** Sorted by rule, then file, then chunk number. */
export function sortFlags(flags: ReadonlyArray<ChunkFlag>): ChunkFlag[] {
  return [...flags].sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || (a.chunk_index ?? -1) - (b.chunk_index ?? -1))
}

export const flagKey = (f: ChunkFlag): string => `${f.file}#${f.chunk_index ?? ''}#${f.rule}`

/** The flagged chip is "on" (panel open) unless it was switched off; it never hides dots. */
export const flaggedPanelOpen = (statuses: ReadonlySet<string> | null): boolean => statuses === null || statuses.has('flagged')
