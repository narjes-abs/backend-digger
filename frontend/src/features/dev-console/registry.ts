import type { ComponentType } from 'react'
import type { ModuleId, SliceId } from '../../api/dev-types'
import type { IconName } from './icons'
import Overview from './modules/overview'
import Ingest from './modules/ingest'
import Pipeline from './modules/pipeline'
import TestLab from './modules/testlab'
import Evaluation from './modules/evaluation'
import Vectors from './modules/vectors'
import Reports from './modules/reports'
import Logs from './modules/logs'
import Diagrams from './modules/diagrams'

export interface DevModule {
  id: ModuleId
  /** rail text */
  label: string
  icon: IconName
  /** path under /dev, no slashes: the module is mounted at /dev/<route>/* (it may use nested routes) */
  route: string
  /** default export of modules/<id>/index.tsx; takes no props, gets the client from useDevClient() */
  component: ComponentType
  /** slice in which the real backend for this module lands; the rail shows a tag while it is later than the current slice */
  slice: SliceId
}

/** One entry per module drives the rail and the routes. Adding a module = one entry + one folder in modules/. */
export const DEV_MODULES: DevModule[] = [
  { id: 'overview', label: 'Overview', icon: 'overview', route: 'overview', component: Overview, slice: 'S6' },
  { id: 'ingest', label: 'Data sources', icon: 'ingest', route: 'ingest', component: Ingest, slice: 'S1' },
  { id: 'pipeline', label: 'Pipeline', icon: 'pipeline', route: 'pipeline', component: Pipeline, slice: 'S1' },
  { id: 'testlab', label: 'Test lab', icon: 'testlab', route: 'testlab', component: TestLab, slice: 'S4' },
  { id: 'evaluation', label: 'Evaluation', icon: 'evaluation', route: 'evaluation', component: Evaluation, slice: 'S4' },
  { id: 'vectors', label: 'Vector map', icon: 'vectors', route: 'vectors', component: Vectors, slice: 'S4' },
  { id: 'reports', label: 'Reports', icon: 'reports', route: 'reports', component: Reports, slice: 'S6' },
  { id: 'logs', label: 'Logs', icon: 'logs', route: 'logs', component: Logs, slice: 'S6' },
  // always available (reads the owner's diagram folder, no backend), so it never shows a slice tag
  { id: 'diagrams', label: 'Diagrams', icon: 'diagrams', route: 'diagrams', component: Diagrams, slice: 'S1' },
]

export function modulePath(id: ModuleId): string {
  const m = DEV_MODULES.find((x) => x.id === id)
  return `/dev/${m?.route ?? id}`
}
