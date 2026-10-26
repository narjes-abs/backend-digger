import type { ReactNode } from 'react'
import { ModulePage } from './ModulePage'

export function ModulePlaceholder({ title, spec, children }: { title: string; spec: string; children?: ReactNode }) {
  return (
    <ModulePage title={title} subtitle={`Placeholder: to be built from docs/design-dev-console.md section ${spec}.`}>
      <div className="dc-card dc-empty">This module has not been built yet.</div>
      {children}
    </ModulePage>
  )
}
