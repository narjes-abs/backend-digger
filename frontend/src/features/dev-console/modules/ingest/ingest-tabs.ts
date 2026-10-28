export const INGEST_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'documents', label: 'Documents' },
  { id: 'failures', label: 'Failures' },
] as const
export type IngestTabId = (typeof INGEST_TABS)[number]['id']

/** The `?tab=` value of the Data sources page; anything unknown, including the former `map` tab, is the Overview. */
export function parseIngestTab(raw: string | null): IngestTabId {
  return INGEST_TABS.find((t) => t.id === raw)?.id ?? 'overview' // the old 'map' value is the Overview now
}
