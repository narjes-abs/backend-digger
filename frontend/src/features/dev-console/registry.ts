import type { ComponentType } from 'react'
import type { LinkModule, ModuleId, SliceId } from '../../api/dev-types'
import type { IconName } from './icons'
import Overview from './modules/overview'
import Ingest from './modules/ingest'
import Pipeline from './modules/pipeline'
import TestLab from './modules/testlab'
import Evaluation from './modules/evaluation'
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
  { id: 'testlab', label: 'Playground', icon: 'testlab', route: 'testlab', component: TestLab, slice: 'S4' },
  { id: 'evaluation', label: 'Evaluation', icon: 'evaluation', route: 'evaluation', component: Evaluation, slice: 'S4' },
  { id: 'logs', label: 'Logs', icon: 'logs', route: 'logs', component: Logs, slice: 'S6' },
  // always available (reads the owner's diagram folder, no backend), so it never shows a slice tag
  { id: 'diagrams', label: 'Diagrams', icon: 'diagrams', route: 'diagrams', component: Diagrams, slice: 'S1' },
]

/** Link target of a module; the legacy 'reports' and 'vectors' ids (still sent by the backend) open the Overview usage tab and Data sources (the map is part of its Overview). */
const OVERVIEW_TABS = { usage: 'Usage', answers: 'Answers', gaps: 'API gaps' } as const

/** Overview sub-tab a legacy 'reports' link belongs to, from the KPI id or the briefing text. */
function reportsTab(hint: { kpiId?: string; text?: string }): keyof typeof OVERVIEW_TABS {
  if (hint.kpiId) return hint.kpiId === 'cost_week' ? 'usage' : 'answers'
  const t = hint.text ?? ''
  if (/\bAPIs?\b/i.test(t)) return 'gaps'
  if (/source|answer|retry|thumb/i.test(t)) return 'answers'
  return 'usage'
}

/** Target and label of a "Open ..." link: the legacy 'reports' id points at the Overview sub-tab it became, labelled by that sub-tab. */
export function linkTarget(id: LinkModule, hint: { kpiId?: string; text?: string } = {}): { to: string; label: string } {
  if (id === 'vectors') return { to: '/dev/ingest', label: 'Data sources' }
  if (id === 'reports') {
    const tab = reportsTab(hint)
    return { to: `/dev/overview?tab=${tab}`, label: OVERVIEW_TABS[tab] }
  }
  return { to: modulePath(id), label: DEV_MODULES.find((m) => m.id === id)?.label ?? id }
}

export function modulePath(id: LinkModule): string {
  if (id === 'reports') return '/dev/overview?tab=usage'
  if (id === 'vectors') return '/dev/ingest'
  const m = DEV_MODULES.find((x) => x.id === id)
  return `/dev/${m?.route ?? id}`
}
