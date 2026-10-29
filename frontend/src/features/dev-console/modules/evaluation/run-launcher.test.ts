import { describe, expect, it } from 'vitest'
import { initialLauncher, launcherReducer, runBody } from './run-launcher'
import type { LauncherAction, LauncherState } from './run-launcher'
import type { RegistryModel } from '../../../../api/dev-real'
import type { Profile } from '../../../../api/dev-types'
import { RAGAS_ALL } from './eval-logic'

const run = (actions: LauncherAction[], s: LauncherState = initialLauncher()) => actions.reduce(launcherReducer, s)
const models = ['a', 'b', 'jev', 'c'].map((id) => ({ id, label: id })) as RegistryModel[]
const pick = { model: 'a', backup: 'b', effort: '' }
const profile = (id: string, values: Profile['values'], active = false): Profile => ({ id, name: id, values, updated_at: '', active })

describe('launcher reducer', () => {
  it('starts with every RAGAs metric ticked, the two optional ones included', () => {
    expect(initialLauncher().ragasMetrics).toEqual([...RAGAS_ALL])
  })
  it('the agent answerer switches the tools group on, the simple one off', () => {
    let s = run([{ type: 'answerer', answerer: 'agent', crag: false }])
    expect(s.groups).toEqual(['retrieval', 'ragas', 'tools'])
    expect(s.crag).toBe(false)
    s = run([{ type: 'answerer', answerer: 'agent', crag: true }], s)
    expect(s.groups.filter((g) => g === 'tools')).toHaveLength(1)
    s = run([{ type: 'answerer', answerer: 'simple_rag', crag: true }], s)
    expect(s.groups).toEqual(['retrieval', 'ragas'])
  })

  it('the backup must differ from a newly picked model', () => {
    const base = run([{ type: 'config', models, defaults: { answer: pick, judge: pick } }])
    expect(run([{ type: 'pick', part: 'answer', field: 'model', value: 'b' }], base).picked.answer).toEqual({ model: 'b', backup: 'a' })
    // `jev` is never a fallback
    const jev = run([{ type: 'config', models: models.slice(0, 3), defaults: { answer: { model: 'a', backup: 'b', effort: '' }, judge: pick } }])
    expect(run([{ type: 'pick', part: 'answer', field: 'model', value: 'b' }], jev).picked.answer.backup).toBe('a')
    // a different model leaves the backup alone
    expect(run([{ type: 'pick', part: 'judge', field: 'model', value: 'c' }], base).picked.judge).toEqual({ model: 'c' })
  })

  it('sends max_cost_usd only when a positive cap is typed', () => {
    expect(runBody(initialLauncher(), undefined)).not.toHaveProperty('max_cost_usd')
    expect(runBody(run([{ type: 'maxCost', value: 1.5 }]), undefined).max_cost_usd).toBe(1.5)
    expect(runBody(run([{ type: 'maxCost', value: 1.5 }, { type: 'maxCost', value: NaN }]), undefined)).not.toHaveProperty('max_cost_usd')
    expect(runBody(run([{ type: 'maxCost', value: 0 }]), undefined)).not.toHaveProperty('max_cost_usd')
  })

  it('the picked fields win over the backend defaults', () => {
    const s = run([{ type: 'config', models, defaults: { answer: pick, judge: pick } }, { type: 'pick', part: 'answer', field: 'effort', value: 'high' }])
    const body = runBody(s, undefined)
    expect(body).toMatchObject({ answer_model: 'a', answer_backup: 'b', answer_effort: 'high', judge_effort: '' })
    expect(runBody(initialLauncher(), undefined)).not.toHaveProperty('answer_model')
  })

  it('a profile fills in mode and k, from the start profile and on a later pick', () => {
    const p1 = profile('p1', { mode_semantic: true, mode_hybrid: true, retrieval_default_mode: 'semantic', retrieval_k: 12 }, true)
    const p2 = profile('p2', { mode_keyword: true, mode_hybrid: true, retrieval_default_mode: 'semantic' })
    let s = run([{ type: 'profiles', profiles: [p1, p2] }])
    expect(s).toMatchObject({ modes: ['semantic'], k: 12 })
    s = run([{ type: 'profile', id: 'p2' }], s)
    expect(s).toMatchObject({ profileId: 'p2', modes: ['keyword'], k: 12 })
    expect(run([{ type: 'profiles', profiles: [p1, p2] }], initialLauncher('p2')).modes).toEqual(['keyword'])
    // no matching profile: the form stays as it was
    expect(run([{ type: 'profiles', profiles: [p2] }]).modes).toEqual(['hybrid'])
  })

  it('ragas toggles and the request body', () => {
    let s = run([{ type: 'group', id: 'ragas' }])
    expect(s.groups).toEqual(['retrieval'])
    expect(runBody(s, 'L')).toMatchObject({ label: 'L', modes: ['hybrid'], k: 8, answerer: 'simple_rag' })
    expect(runBody(s, 'L')).not.toHaveProperty('judge_mode')
    s = run([{ type: 'ragasMetric', name: 'faithfulness' }], s)
    expect(s.groups).toContain('ragas')
    expect(s.ragasMetrics).toEqual(['faithfulness'])
    expect(runBody(s, undefined)).toMatchObject({ ragas_metrics: ['faithfulness'], judge_mode: 'single' })
    s = run([{ type: 'group', id: 'tools' }], s)
    expect(s.groups).toContain('tools')
  })

  it('submit state', () => {
    let s = run([{ type: 'failed', message: 'x' }])
    expect(s).toMatchObject({ error: 'x', starting: false })
    s = run([{ type: 'submit' }], s)
    expect(s).toMatchObject({ error: '', starting: true })
    expect(run([{ type: 'submitted' }], s).starting).toBe(false)
  })
})
