import { useReducer } from 'react'
import type { Profile, SettingSchema } from '../../../../api/dev-types'
import { editorFlows, editorReducer, initialEditor, selectedOf, switchOutcome } from './profile-editor'
import type { PipelineApi } from './profile-api'

/** The profile editor: state and transitions from `editorReducer`, writes through the PipelineApi. */
export function useProfileEditor(api: PipelineApi, settings: SettingSchema[], initialProfiles: Profile[], fromUrl: string | null, onSelected: (id: string) => void) {
  const [state, dispatch] = useReducer(editorReducer, undefined, () => initialEditor(settings, initialProfiles, fromUrl))
  const flows = editorFlows(api, dispatch, onSelected)

  function requestSwitch(id: string) {
    dispatch({ type: 'requestSwitch', id })
    if (switchOutcome(state, id) === 'switch') onSelected(id)
  }
  function confirmSwitch() {
    const id = state.pendingSwitch
    dispatch({ type: 'confirmSwitch' })
    if (id && state.profiles.some((p) => p.id === id)) onSelected(id)
  }
  return {
    state, dispatch, selected: selectedOf(state), requestSwitch, confirmSwitch,
    save: () => flows.save(state), duplicate: () => flows.duplicate(state), rename: () => flows.rename(state),
    remove: () => flows.remove(state), makeActive: () => flows.makeActive(state),
  }
}
