import { RAGAS_METRICS, ragasMetricsBody, toggleRagasGroup, toggleRagasMetric } from './eval-logic'
import type { ModelPick, RegistryModel } from '../../../../api/dev-real'
import type { Profile } from '../../../../api/dev-types'
import type { Answerer, JudgeMode, NewRunBody } from './eval-types'

export const MODES = ['semantic', 'keyword', 'hybrid']
export const shortModel = (id: string) => id.split('/').pop() ?? id

export type Part = 'answer' | 'judge'
type Picks = Record<Part, Partial<ModelPick>>

/** The whole "New run" form: every rule below lives in `launcherReducer`, one transition per action. */
export interface LauncherState {
  modes: string[]
  k: number
  groups: string[]
  ragasMetrics: string[]
  answerer: Answerer
  crag: boolean
  judgeMode: JudgeMode
  /** spend cap in USD; undefined = the backend's default cap */
  maxCostUsd?: number
  /** '' = the active profile */
  profileId: string
  profiles: Profile[]
  models: RegistryModel[]
  /** the backend's starting models; set once the config is loaded */
  defaults?: { answer: ModelPick; judge: ModelPick }
  /** what the user changed; the rest comes from `defaults` */
  picked: Picks
  error: string
  starting: boolean
}

export type LauncherAction =
  | { type: 'config'; models: RegistryModel[]; defaults?: { answer: ModelPick; judge: ModelPick } }
  | { type: 'profiles'; profiles: Profile[] }
  | { type: 'profile'; id: string }
  | { type: 'k'; k: number }
  | { type: 'mode'; mode: string }
  | { type: 'answerer'; answerer: Answerer; crag: boolean }
  | { type: 'group'; id: string }
  | { type: 'ragasMetric'; name: string }
  | { type: 'judgeMode'; mode: JudgeMode }
  | { type: 'maxCost'; value: number }
  | { type: 'pick'; part: Part; field: keyof ModelPick; value: string }
  | { type: 'submit' }
  | { type: 'submitted' }
  | { type: 'failed'; message: string }

export const initialLauncher = (profileId = ''): LauncherState => ({
  modes: ['hybrid'], k: 8, groups: ['retrieval', 'ragas'], ragasMetrics: [...RAGAS_METRICS], answerer: 'simple_rag', crag: true, judgeMode: 'single',
  profileId, profiles: [], models: [], picked: { answer: {}, judge: {} }, error: '', starting: false,
})

export const findProfile = (profiles: Profile[], id: string) => profiles.find((p) => (id ? p.id === id : p.active))
export const pickOf = (s: LauncherState, part: Part): ModelPick => ({ model: '', backup: '', effort: '', ...s.defaults?.[part], ...s.picked[part] })

/** A profile fills in its retrieval settings (still editable). */
function withProfile(s: LauncherState, p: Profile | undefined): LauncherState {
  if (!p) return s
  const on = MODES.filter((m) => p.values[`mode_${m}`] === true)
  const def = String(p.values.retrieval_default_mode ?? '')
  return { ...s, modes: on.includes(def) ? [def] : on.slice(0, 1), k: typeof p.values.retrieval_k === 'number' ? p.values.retrieval_k : s.k }
}

export function launcherReducer(s: LauncherState, a: LauncherAction): LauncherState {
  switch (a.type) {
    case 'config': return { ...s, models: a.models, defaults: a.defaults }
    case 'profiles': return withProfile({ ...s, profiles: a.profiles }, findProfile(a.profiles, s.profileId))
    case 'profile': return withProfile({ ...s, profileId: a.id }, findProfile(s.profiles, a.id))
    case 'k': return { ...s, k: a.k }
    case 'mode': return { ...s, modes: [a.mode] }
    // tools need the agent: it switches the tools group on, the simple answerer switches it off
    case 'answerer': return { ...s, answerer: a.answerer, crag: a.crag, groups: a.answerer === 'agent' ? (s.groups.includes('tools') ? s.groups : [...s.groups, 'tools']) : s.groups.filter((g) => g !== 'tools') }
    case 'group': {
      if (a.id === 'ragas') return { ...s, ...toggleRagasGroup(s) }
      return { ...s, groups: s.groups.includes(a.id) ? s.groups.filter((g) => g !== a.id) : [...s.groups, a.id] }
    }
    case 'ragasMetric': return { ...s, ...toggleRagasMetric({ groups: s.groups, ragasMetrics: s.groups.includes('ragas') ? s.ragasMetrics : [] }, a.name) }
    case 'judgeMode': return { ...s, judgeMode: a.mode }
    case 'maxCost': return { ...s, maxCostUsd: Number.isFinite(a.value) && a.value > 0 ? a.value : undefined }
    case 'pick': {
      const next = { ...s.picked[a.part], [a.field]: a.value }
      const cur = { ...pickOf(s, a.part), ...next }
      // the backup must differ from the model
      if (a.field === 'model' && cur.backup === a.value) next.backup = s.models.find((m) => m.id !== a.value && m.id !== 'jev')?.id ?? cur.backup
      return { ...s, picked: { ...s.picked, [a.part]: next } }
    }
    case 'submit': return { ...s, starting: true, error: '' }
    case 'submitted': return { ...s, starting: false }
    case 'failed': return { ...s, starting: false, error: a.message }
  }
}

/** The request body of the form; model fields only once the backend defaults are known. */
export function runBody(s: LauncherState, label: string | undefined): NewRunBody {
  const answer = pickOf(s, 'answer')
  const judge = pickOf(s, 'judge')
  return {
    label, answerer: s.answerer, ...(s.answerer === 'agent' ? { crag: s.crag } : {}), modes: MODES.filter((m) => s.modes.includes(m)), k: s.k, groups: s.groups,
    ...ragasMetricsBody(s.groups, s.ragasMetrics), ...(s.groups.includes('ragas') ? { judge_mode: s.judgeMode } : {}), profile_id: s.profileId || undefined,
    ...(s.maxCostUsd !== undefined ? { max_cost_usd: s.maxCostUsd } : {}),
    ...(s.defaults ? { answer_model: answer.model, answer_backup: answer.backup, answer_effort: answer.effort, judge_model: judge.model, judge_backup: judge.backup, judge_effort: judge.effort } : {}),
  }
}
