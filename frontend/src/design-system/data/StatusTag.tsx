import type { ReactNode } from 'react'

export interface StatusTagProps {
  /** ok / warn / bad colour the tag; none is the neutral tag */
  tone?: 'ok' | 'warn' | 'bad'
  children: ReactNode
}

/** One word of status as a tag (indexed, stale, failed...). */
export function StatusTag({ tone, children }: StatusTagProps) {
  return <span className={`dc-tag${tone ? ` dc-tag--${tone}` : ''}`}>{children}</span>
}
