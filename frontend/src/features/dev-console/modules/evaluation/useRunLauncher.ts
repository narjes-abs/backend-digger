import { useEffect, useReducer } from 'react'
import type { FormEvent } from 'react'
import { getRetrievalConfig } from '../../../../api/dev-real'
import { listRealProfiles } from '../pipeline/profile-api'
import { startRun } from './eval-api'
import { answererLabel } from './eval-logic'
import { findProfile, initialLauncher, launcherReducer, pickOf, runBody } from './run-launcher'
import { shortModel } from '../../../../api/format'

/** The "New run" form: state and rules from `launcherReducer`, loads the models and profiles, submits. */
export function useRunLauncher(initialProfile: string, busy: boolean, onStarted: (id: string) => void) {
  const [state, dispatch] = useReducer(launcherReducer, initialProfile, initialLauncher)
  useEffect(() => {
    getRetrievalConfig().then((c) => dispatch({ type: 'config', models: c.models ?? [], defaults: c.eval_defaults }), () => { /* no models: the run uses the defaults */ })
    listRealProfiles().then((profiles) => dispatch({ type: 'profiles', profiles }), () => { /* no profiles: the run uses the active one */ })
  }, [])
  const answer = pickOf(state, 'answer')
  const judge = pickOf(state, 'judge')
  const ok = state.modes.length > 0 && state.groups.length > 0 && !busy && !state.starting

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ok) return
    dispatch({ type: 'submit' })
    try {
      const r = await startRun(runBody(state, answer.model ? `${shortModel(answer.model)} · ${answererLabel(state.answerer, state.crag)}` : undefined))
      onStarted(r.run_id)
      dispatch({ type: 'submitted' })
    } catch (x) {
      dispatch({ type: 'failed', message: x instanceof Error ? x.message : String(x) })
    }
  }
  return { state, dispatch, submit, ok, answer, judge, profile: findProfile(state.profiles, state.profileId) }
}
