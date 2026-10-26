import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { LogRef } from '../../../api/dev-types'
import { rawLogPath } from '../../../api/dev-logic'

/** "Open raw log": opens the raw log viewer in a new tab, at the line or time range of `log`. */
export function RawLogLink({ log, children, className = 'dc-link' }: { log: LogRef; children?: ReactNode; className?: string }) {
  return (
    <Link to={rawLogPath(log)} target="_blank" rel="noopener" className={className}>
      {children ?? 'Open raw log'}
    </Link>
  )
}
