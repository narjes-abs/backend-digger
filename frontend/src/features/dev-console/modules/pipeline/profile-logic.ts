import { shortModel } from '../../../../api/format'
import type { Profile, SettingSchema, SettingValue, StepSchema } from '../../../../api/dev-types'

/** A free profile name based on `base`: "base", then "base 2", "base 3" ... (case-insensitive). */
export function uniqueName(base: string, existing: string[]): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()))
  const clean = base.trim() || 'profile'
  if (!taken.has(clean.toLowerCase())) return clean
  let i = 2
  while (taken.has(`${clean} ${i}`.toLowerCase())) i += 1
  return `${clean} ${i}`
}

/** A URL-safe id from a name that is not used by another profile. */
export function newProfileId(name: string, existingIds: string[]): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'profile'
  if (!existingIds.includes(slug)) return slug
  let i = 2
  while (existingIds.includes(`${slug}-${i}`)) i += 1
  return `${slug}-${i}`
}

/** Name for a copy: "<name> copy", "<name> copy 2" ... */
export function copyName(name: string, existing: string[]): string {
  return uniqueName(`${name} copy`, existing)
}

/** Rename check: returns an error message, or undefined when the name is fine. */
export function renameError(name: string, current: Profile, all: Profile[]): string | undefined {
  const n = name.trim()
  if (!n) return 'Name is required'
  if (n.length > 40) return 'Name is too long (40 characters at most)'
  if (all.some((p) => p.id !== current.id && p.name.trim().toLowerCase() === n.toLowerCase())) return 'Another profile has this name'
  return undefined
}

// ---------- summary header: flow strip, modes, differences, latest evaluation ----------

type Values = Record<string, SettingValue>

export const MODE_FLAGS = { semantic: 'mode_semantic', keyword: 'mode_keyword', hybrid: 'mode_hybrid' } as const
export type SearchMode = keyof typeof MODE_FLAGS
export const MODES = Object.keys(MODE_FLAGS) as SearchMode[]

const num = (v: SettingValue | undefined) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '?')
const str = (v: SettingValue | undefined) => (typeof v === 'string' && v ? v : '?')

/** "openai/text-embedding-3-small" becomes "text-embedding-3-small"; "?" when unset. */
export const shortModelValue = (id: SettingValue | undefined): string => shortModel(str(id).replace(/^jev\//, ''))

/** Display text for a value in diffs and lists; long text is cut (the full value belongs in a tooltip). */
export function showValue(v: SettingValue | undefined): string {
  if (v === undefined) return '(not set)'
  if (typeof v === 'boolean') return v ? 'on' : 'off'
  if (typeof v === 'number' && Number.isNaN(v)) return '(empty)'
  const s = String(v)
  return s.length > 60 ? `${s.slice(0, 57)}...` : s
}

export interface FlowStep {
  id: string
  label: string
  /** the key value of the step, e.g. "800/120" */
  value: string
  /** id of the settings card to scroll to (steps with a card) */
  card?: string
  /** other module to open (steps without a card) */
  href?: string
}

/** The pipeline as a strip: Load, Chunk, Embed, Store, Retrieve, Generate, Agent, Guards, each with its key value. */
export function flowSteps(v: Values): FlowStep[] {
  const effort = typeof v.agent_reasoning_effort === 'string' && v.agent_reasoning_effort ? ` · ${v.agent_reasoning_effort}` : ''
  return [
    { id: 'load', label: 'Load', value: 'sources', href: '/dev/ingest' },
    { id: 'chunking', label: 'Chunk', value: `${num(v.chunk_size)}/${num(v.chunk_overlap)}`, card: 'chunking' },
    { id: 'embedding', label: 'Embed', value: shortModelValue(v.embedding_model), card: 'embedding' },
    { id: 'store', label: 'Store', value: 'vectors + BM25', href: '/dev/ingest' },
    { id: 'retrieval', label: 'Retrieve', value: `${str(v.retrieval_default_mode)} · k ${num(v.retrieval_k)}`, card: 'retrieval' },
    { id: 'generation', label: 'Generate', value: `${shortModelValue(v.chat_model)}${effort}`, card: 'generation' },
    { id: 'agent', label: 'Agent', value: `${num(v.agent_max_tool_calls)} calls max`, card: 'agent' },
    { id: 'guards', label: 'Guards', value: `${num(v.max_question_chars)} chars`, card: 'guards' },
  ]
}

/** Search modes that are switched on. */
export function activeModes(v: Values): SearchMode[] {
  return MODES.filter((m) => v[MODE_FLAGS[m]] === true)
}

/** Turn one mode on or off; returns new values. */
export function toggleMode(v: Values, mode: SearchMode): Values {
  return { ...v, [MODE_FLAGS[mode]]: v[MODE_FLAGS[mode]] !== true }
}

/** One choice of three: the picked mode becomes the default and the only modes switched on (hybrid needs semantic and keyword, so all three). */
export function pickMode(v: Values, mode: SearchMode): Values {
  const on: SearchMode[] = mode === 'hybrid' ? ['semantic', 'keyword', 'hybrid'] : [mode]
  return { ...v, ...Object.fromEntries(MODES.map((m) => [MODE_FLAGS[m], on.includes(m)])), retrieval_default_mode: mode }
}

/** Errors of the search mode settings, by setting key (same rules as the backend). */
export function modeErrors(v: Values): Record<string, string> {
  if (MODES.every((m) => v[MODE_FLAGS[m]] === undefined)) return {} // schema without mode settings (offline demo): nothing to check
  const on = activeModes(v)
  const out: Record<string, string> = {}
  if (on.length === 0) out[MODE_FLAGS.semantic] = 'Switch on at least one search mode'
  const def = v.retrieval_default_mode
  if (on.length > 0 && typeof def === 'string' && !on.includes(def as SearchMode)) out.retrieval_default_mode = `Default mode must be on: switch on ${def} or pick another default`
  if (v.mode_hybrid === true && !(v.mode_semantic === true && v.mode_keyword === true)) out[MODE_FLAGS.hybrid] = 'Hybrid needs both semantic and keyword on'
  return out
}

export interface Difference { key: string; label: string; from: string; to: string }

/** Settings where `values` differ from `base`, as readable lines ("from" is the base value). */
export function differences(values: Values, base: Values, labelOf: Map<string, string>): Difference[] {
  const keys = [...new Set([...Object.keys(values), ...Object.keys(base)])].sort()
  return keys.filter((k) => values[k] !== base[k]).map((k) => ({ key: k, label: labelOf.get(k) ?? k, from: showValue(base[k]), to: showValue(values[k]) }))
}

interface RunLike { status: string; started_at: string; config: { profile?: { id: string } | null } }

/** The newest finished evaluation run whose config used this profile. */
export function latestRunFor<T extends RunLike>(runs: T[], profileId: string): T | undefined {
  return runs
    .filter((r) => r.status === 'done' && r.config.profile?.id === profileId)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))[0]
}

// ---------- steps with a "Use for" group selector ----------

/** The group shown first: the selector's first option, or undefined when the step has no selector. */
export function defaultGroup(step: Pick<StepSchema, 'group_selector'>): string | undefined {
  return step.group_selector?.options[0]?.value
}

/** Settings visible for the chosen group: ungrouped ones always, grouped ones only for `group`. Without a selector, all of them. */
export function visibleSettings(step: Pick<StepSchema, 'group_selector' | 'settings'>, group: string | undefined): SettingSchema[] {
  if (!step.group_selector) return step.settings
  const g = group ?? defaultGroup(step)
  return step.settings.filter((s) => !s.group || s.group === g)
}

/** Number of changed settings per group value (settings without a group are not counted here). */
export function changedByGroup(step: Pick<StepSchema, 'group_selector' | 'settings'>, changed: Set<string>): Record<string, number> {
  const out: Record<string, number> = {}
  if (!step.group_selector) return out
  for (const o of step.group_selector.options) out[o.value] = 0
  for (const s of step.settings) if (s.group && changed.has(s.key) && s.group in out) out[s.group] += 1
  return out
}

/** Same rule as the backend: within one group the backup model must differ from the main model (keys ending in `_model` and `_backup`). Error is put on the backup. */
export function backupErrors(settings: SettingSchema[], v: Values): Record<string, string> {
  const out: Record<string, string> = {}
  const byGroup = new Map<string, SettingSchema[]>()
  for (const s of settings) if (s.group) byGroup.set(s.group, [...(byGroup.get(s.group) ?? []), s])
  for (const list of byGroup.values()) {
    const model = list.find((s) => s.key.endsWith('_model'))
    const backup = list.find((s) => s.key.endsWith('_backup'))
    if (!model || !backup) continue
    const m = v[model.key] ?? model.default
    const b = v[backup.key] ?? backup.default
    if (m !== '' && m === b) out[backup.key] = 'The backup model must be different from the main model.'
  }
  return out
}
