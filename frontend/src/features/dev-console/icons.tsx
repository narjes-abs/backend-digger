export type IconName = 'overview' | 'ingest' | 'pipeline' | 'testlab' | 'evaluation' | 'vectors' | 'reports' | 'logs' | 'diagrams' | 'designsystem'

const PATHS: Record<IconName, string> = {
  overview: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  ingest: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  pipeline: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6',
  testlab: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8',
  evaluation: 'M4 12l5 5L20 6M4 20h16',
  vectors: 'M6 17a2 2 0 1 0 0 .01M17 7a2 2 0 1 0 0 .01M18 18a2 2 0 1 0 0 .01M10 10a2 2 0 1 0 0 .01M4 4v16h16',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  logs: 'M5 6h14M5 12h14M5 18h9',
  designsystem: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7',
  diagrams: 'M4 4h6v5H4zM14 4h6v5h-6zM9 15h6v5H9zM7 9v3h10V9M12 12v3',
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  )
}
