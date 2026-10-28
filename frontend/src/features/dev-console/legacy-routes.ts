/** Where an old /dev/vectors?focus=... link goes now that the Vector map is part of the Data sources Overview. */
export function legacyVectorsTarget(search: string): string {
  const focus = new URLSearchParams(search).get('focus')
  return focus ? `/dev/ingest?focus=${encodeURIComponent(focus)}` : '/dev/ingest'
}

/** Where an old /dev/reports?tab=...&range=... link goes now that Reports is merged into Overview, Logs and Data sources. */
export function legacyReportsTarget(search: string): string {
  const params = new URLSearchParams(search)
  const tab = params.get('tab')
  const range = params.get('range')
  const rangeQuery = range === '24h' || range === '7d' || range === '30d' ? `&range=${range}` : ''
  if (tab === 'freshness') return '/dev/ingest'
  if (tab === 'errors') return `/dev/logs${rangeQuery ? `?${rangeQuery.slice(1)}` : ''}`
  const next = tab === 'answers' || tab === 'gaps' ? tab : 'usage'
  return `/dev/overview?tab=${next}${rangeQuery}`
}
