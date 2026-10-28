import { useId, type ReactNode } from 'react'
import type { LogRef } from '../../../../api/dev-types'
import { RawLogLink } from '../../components'

/** A titled card with an optional raw-log link at its foot. */
export function Card({ title, children, log }: { title: string; children: ReactNode; log?: LogRef }) {
  const id = useId()
  return (
    <section className="dc-card" aria-labelledby={id}>
      <div className="dc-card__head"><h3 className="dc-card__title" id={id}>{title}</h3></div>
      {children}
      {log && <div className="overview-foot"><RawLogLink log={log} /></div>}
    </section>
  )
}

export function Grid({ children }: { children: ReactNode }) {
  return <div className="dc-grid" style={{ ['--dc-min' as string]: '340px' }}>{children}</div>
}

