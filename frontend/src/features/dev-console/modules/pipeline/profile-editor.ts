import type { Dispatch } from 'react'
import type { Profile, SettingSchema, SettingValue } from '../../../../api/dev-types'
import { applyDefaults, diffValues, validate } from '../../../../design-system'
import { backupErrors, copyName, modeErrors, renameError } from './profile-logic'
import type { PipelineApi } from './profile-api'

type Values = Record<string, SettingValue>

/** The profile editor: which profile is open, its draft, and the transient flags around saving, renaming and switching. */
export interface EditorState {
  settings: SettingSchema[]
  profiles: Profile[]
  selectedId: string
  draft: Values
  compareId: string
  busy: boolean
  message: string
  failure: string
  /** the shown option of each step's group selector */
  groups: Record<string, string>
  renaming: boolean
  renameValue: string
  /** a profile the user wants to switch to while the draft has unsaved changes (waits for a confirm) */
  pendingSwitch: string | null
}

export type EditorAction =
  | { type: 'select'; id: string }
  | { type: 'requestSwitch'; id: string }
  | { type: 'confirmSwitch' }
  | { type: 'cancelSwitch' }
  | { type: 'compare'; id: string }
  | { type: 'draft'; values: Values }
  | { type: 'setting'; key: string; value: SettingValue }
  | { type: 'discard' }
  | { type: 'group'; step: string; value: string }
  | { type: 'startRename' }
  | { type: 'renameInput'; value: string }
  | { type: 'cancelRename' }
  | { type: 'begin' }
  | { type: 'failed'; message: string }
  | { type: 'saved'; profiles: Profile[]; message: string }
  | { type: 'duplicated'; profiles: Profile[]; created: Profile; message: string }
  | { type: 'renamed'; profiles: Profile[]; message: string }
  | { type: 'removed'; profiles: Profile[]; message: string }
  | { type: 'activated'; profiles: Profile[]; message: string }

export const selectedOf = (s: EditorState): Profile => s.profiles.find((p) => p.id === s.selectedId) ?? s.profiles[0]
export const savedOf = (s: EditorState): Values => applyDefaults(s.settings, selectedOf(s).values)
export const changedKeys = (s: EditorState): Set<string> => new Set(diffValues(s.draft, savedOf(s)).map((d) => d.key))
export const editorErrors = (settings: SettingSchema[], draft: Values): Record<string, string> => ({ ...validate(settings, draft), ...modeErrors(draft), ...backupErrors(settings, draft) })

/** Starts on the profile from the URL, else the active one, else the first. */
export function initialEditor(settings: SettingSchema[], profiles: Profile[], fromUrl: string | null): EditorState {
  const first = profiles.some((p) => p.id === fromUrl) ? (fromUrl as string) : (profiles.find((p) => p.active) ?? profiles[0]).id
  const s: EditorState = { settings, profiles, selectedId: first, draft: {}, compareId: '', busy: false, message: '', failure: '', groups: {}, renaming: false, renameValue: '', pendingSwitch: null }
  return { ...s, draft: savedOf(s) }
}

/** Switching away: the same profile does nothing, unsaved changes ask first, otherwise it just switches. */
export function switchOutcome(s: EditorState, id: string): 'same' | 'confirm' | 'switch' {
  if (id === selectedOf(s).id) return 'same'
  return changedKeys(s).size > 0 ? 'confirm' : 'switch'
}

function select(s: EditorState, id: string): EditorState {
  const p = s.profiles.find((x) => x.id === id)
  if (!p) return s
  return { ...s, selectedId: id, draft: applyDefaults(s.settings, p.values), compareId: '', renaming: false, message: '', failure: '' }
}

export function editorReducer(s: EditorState, a: EditorAction): EditorState {
  switch (a.type) {
    case 'select': return select(s, a.id)
    case 'requestSwitch': {
      const out = switchOutcome(s, a.id)
      return out === 'confirm' ? { ...s, pendingSwitch: a.id } : out === 'switch' ? select(s, a.id) : s
    }
    case 'confirmSwitch': return s.pendingSwitch ? select({ ...s, pendingSwitch: null }, s.pendingSwitch) : { ...s, pendingSwitch: null }
    case 'cancelSwitch': return { ...s, pendingSwitch: null }
    case 'compare': return { ...s, compareId: a.id }
    case 'draft': return { ...s, message: '', draft: a.values }
    case 'setting': return { ...s, message: '', draft: { ...s.draft, [a.key]: a.value } }
    case 'discard': return { ...s, draft: savedOf(s), message: 'Changes discarded.' }
    case 'group': return { ...s, groups: { ...s.groups, [a.step]: a.value } }
    case 'startRename': return { ...s, renaming: true, renameValue: selectedOf(s).name }
    case 'renameInput': return { ...s, renameValue: a.value }
    case 'cancelRename': return { ...s, renaming: false }
    case 'begin': return { ...s, busy: true, failure: '' }
    case 'failed': return { ...s, busy: false, failure: a.message }
    case 'saved': return { ...s, busy: false, profiles: a.profiles, message: a.message }
    case 'duplicated': return { ...s, busy: false, profiles: a.profiles, selectedId: a.created.id, compareId: '', message: a.message }
    case 'renamed': return { ...s, busy: false, profiles: a.profiles, renaming: false, message: a.message }
    case 'removed': {
      const first = a.profiles.find((p) => p.active) ?? a.profiles[0]
      return { ...s, busy: false, profiles: a.profiles, selectedId: first.id, draft: applyDefaults(s.settings, first.values), message: a.message }
    }
    case 'activated': return { ...s, busy: false, profiles: a.profiles, message: a.message }
  }
}

/**
 * The writes of the editor against the PipelineApi. Each takes the state it was started from, dispatches the outcome,
 * and calls `onSelected` when the open profile changes (so the page can put it in the URL).
 */
export function editorFlows(api: PipelineApi, dispatch: Dispatch<EditorAction>, onSelected: (id: string) => void) {
  /** Runs a write; shows the server's message when it fails. */
  async function run<T>(work: () => Promise<T>, failMessage: string): Promise<T | undefined> {
    dispatch({ type: 'begin' })
    try {
      return await work()
    } catch (e) {
      dispatch({ type: 'failed', message: `${failMessage}: ${e instanceof Error ? e.message : String(e)}` })
      return undefined
    }
  }

  return {
    async save(s: EditorState): Promise<boolean> {
      const selected = selectedOf(s)
      if (Object.keys(editorErrors(s.settings, s.draft)).length || selected.builtin === true) return false
      const next = await run(() => api.update(selected.id, { values: s.draft }), 'Could not save')
      if (!next) return false
      dispatch({ type: 'saved', profiles: next, message: `Saved profile "${selected.name}".` })
      return true
    },
    async duplicate(s: EditorState) {
      const selected = selectedOf(s)
      const name = copyName(selected.name, s.profiles.map((p) => p.name))
      const r = await run(() => api.create(name, s.draft, selected.id), 'Could not duplicate')
      if (!r) return
      dispatch({ type: 'duplicated', profiles: r.profiles, created: r.created, message: `Created "${name}" from the current values.` })
      onSelected(r.created.id)
    },
    async rename(s: EditorState) {
      const selected = selectedOf(s)
      if (renameError(s.renameValue, selected, s.profiles)) return
      const name = s.renameValue.trim()
      const next = await run(() => api.update(selected.id, { name }), 'Could not rename')
      if (next) dispatch({ type: 'renamed', profiles: next, message: `Renamed to "${name}".` })
    },
    async remove(s: EditorState) {
      const selected = selectedOf(s)
      const next = await run(() => api.remove(selected.id), 'Could not delete')
      if (!next) return
      dispatch({ type: 'removed', profiles: next, message: `Deleted profile "${selected.name}".` })
      onSelected((next.find((p) => p.active) ?? next[0]).id)
    },
    async makeActive(s: EditorState) {
      const selected = selectedOf(s)
      if (!api.activate) return
      const next = await run(() => api.activate!(selected.id), 'Could not activate')
      if (next) dispatch({ type: 'activated', profiles: next, message: `"${selected.name}" is now the active profile: search, the chat agent and new evaluation runs use it.` })
    },
  }
}
