import { describe, expect, it } from 'vitest'
import type { Profile } from '../../../../api/dev-types'
import { activeModes, backupErrors, changedByGroup, copyName, defaultGroup, visibleSettings, differences, flowSteps, latestRunFor, modeErrors, newProfileId, pickMode, renameError, shortModelValue as shortModel, showValue, toggleMode, uniqueName } from './profile-logic'

const p = (id: string, name: string): Profile => ({ id, name, values: {}, updated_at: '2026-10-20T09:00:00Z' })

describe('profile-logic', () => {
  it('uniqueName adds a counter only when needed', () => {
    expect(uniqueName('fast', ['default'])).toBe('fast')
    expect(uniqueName('Default', ['default'])).toBe('Default 2')
    expect(uniqueName('a', ['a', 'a 2'])).toBe('a 3')
    expect(uniqueName('  ', [])).toBe('profile')
  })
  it('newProfileId makes a slug and avoids collisions', () => {
    expect(newProfileId('Hybrid Test!', [])).toBe('hybrid-test')
    expect(newProfileId('default', ['default'])).toBe('default-2')
    expect(newProfileId('???', [])).toBe('profile')
  })
  it('copyName', () => {
    expect(copyName('default', ['default'])).toBe('default copy')
    expect(copyName('default', ['default', 'default copy'])).toBe('default copy 2')
  })
  it('renameError', () => {
    const all = [p('a', 'alpha'), p('b', 'beta')]
    expect(renameError('', all[0], all)).toBe('Name is required')
    expect(renameError('Beta', all[0], all)).toBe('Another profile has this name')
    expect(renameError('ALPHA', all[0], all)).toBeUndefined()
    expect(renameError('x'.repeat(41), all[0], all)).toMatch(/too long/)
  })
})

const base = { chunk_size: 800, chunk_overlap: 120, embedding_model: 'openai/text-embedding-3-small', retrieval_default_mode: 'hybrid', retrieval_k: 8, chat_model: 'openai/gpt-x', agent_reasoning_effort: 'low', agent_max_tool_calls: 6, max_question_chars: 2000, mode_semantic: true, mode_keyword: true, mode_hybrid: true }

describe('summary header logic', () => {
  it('shortModel and showValue', () => {
    expect(shortModel('openai/text-embedding-3-small')).toBe('text-embedding-3-small')
    expect(shortModel('plain')).toBe('plain')
    expect(shortModel('jev/openai/gpt-5-mini')).toBe('gpt-5-mini')
    expect(shortModel(undefined)).toBe('?')
    expect(showValue(true)).toBe('on')
    expect(showValue(Number.NaN)).toBe('(empty)')
    expect(showValue('x'.repeat(80))).toHaveLength(60)
  })
  it('flowSteps shows the key value per step', () => {
    const steps = flowSteps(base)
    expect(steps.map((s) => s.label)).toEqual(['Load', 'Chunk', 'Embed', 'Store', 'Retrieve', 'Generate', 'Agent', 'Guards'])
    expect(steps.find((s) => s.id === 'chunking')?.value).toBe('800/120')
    expect(steps.find((s) => s.id === 'retrieval')?.value).toBe('hybrid · k 8')
    expect(steps.find((s) => s.id === 'generation')?.value).toBe('gpt-x · low')
    expect(steps.find((s) => s.id === 'load')?.href).toBe('/dev/ingest')
    expect(steps.find((s) => s.id === 'guards')?.card).toBe('guards')
  })
  it('pickMode: one choice sets the default and the modes on, and stays valid', () => {
    const kw = pickMode(base, 'keyword')
    expect(activeModes(kw)).toEqual(['keyword'])
    expect(kw.retrieval_default_mode).toBe('keyword')
    expect(modeErrors(kw)).toEqual({})
    const hy = pickMode(kw, 'hybrid')
    expect(activeModes(hy)).toEqual(['semantic', 'keyword', 'hybrid'])
    expect(modeErrors(hy)).toEqual({})
  })
  it('modes: toggle and validation', () => {
    expect(activeModes(base)).toEqual(['semantic', 'keyword', 'hybrid'])
    expect(toggleMode(base, 'hybrid').mode_hybrid).toBe(false)
    expect(modeErrors(base)).toEqual({})
    expect(modeErrors(toggleMode(base, 'hybrid')).retrieval_default_mode).toMatch(/must be on/)
    expect(modeErrors(toggleMode(base, 'keyword')).mode_hybrid).toMatch(/both/)
    const none = { ...base, mode_semantic: false, mode_keyword: false, mode_hybrid: false }
    expect(modeErrors(none).mode_semantic).toMatch(/at least one/)
  })
  it('differences list readable lines against a base', () => {
    const labels = new Map([['chunk_size', 'Chunk size']])
    expect(differences(base, base, labels)).toEqual([])
    expect(differences({ ...base, chunk_size: 1000 }, base, labels)).toEqual([{ key: 'chunk_size', label: 'Chunk size', from: '800', to: '1000' }])
  })
  it('latestRunFor picks the newest finished run of the profile', () => {
    const r = (id: string, at: string, status: string, pid: string) => ({ id, status, started_at: at, config: { profile: { id: pid } } })
    const runs = [r('a', '2026-10-01', 'done', 'p'), r('b', '2026-10-03', 'done', 'p'), r('c', '2026-10-05', 'running', 'p'), r('d', '2026-10-06', 'done', 'q')]
    expect(latestRunFor(runs, 'p')?.id).toBe('b')
    expect(latestRunFor(runs, 'zzz')).toBeUndefined()
  })
})

describe('LLM step groups', () => {
  const step = {
    group_selector: { label: 'Use for', options: [{ value: 'chat', label: 'Chat' }, { value: 'crag', label: 'CRAG' }] },
    settings: [
      { key: 'a', label: 'A', type: 'select', default: 'x', slice: 'S1', group: 'chat' },
      { key: 'b', label: 'B', type: 'select', default: 'y', slice: 'S1', group: 'crag' },
      { key: 'c', label: 'C', type: 'number', default: 1, slice: 'S1' },
    ],
  } as const
  const settings = [...step.settings] as unknown as import('../../../../api/dev-types').SettingSchema[]
  const st = { group_selector: step.group_selector, settings } as unknown as import('../../../../api/dev-types').StepSchema
  it('defaults to the first option and filters by group, keeping ungrouped settings', () => {
    expect(defaultGroup(st)).toBe('chat')
    expect(visibleSettings(st, undefined).map((s) => s.key)).toEqual(['a', 'c'])
    expect(visibleSettings(st, 'crag').map((s) => s.key)).toEqual(['b', 'c'])
  })
  it('shows everything for a step without a selector', () => {
    expect(visibleSettings({ settings }, 'crag')).toHaveLength(3)
    expect(changedByGroup({ settings }, new Set(['a']))).toEqual({})
  })
  it('counts changes per group', () => {
    expect(changedByGroup(st, new Set(['b', 'c']))).toEqual({ chat: 0, crag: 1 })
  })
  it('backup equal to model is an error on the backup', () => {
    const s = [
      { key: 'chat_model', group: 'chat', default: 'm1' }, { key: 'llm_chat_backup', group: 'chat', default: 'm2' },
    ] as unknown as import('../../../../api/dev-types').SettingSchema[]
    expect(backupErrors(s, {})).toEqual({})
    expect(Object.keys(backupErrors(s, { llm_chat_backup: 'm1' }))).toEqual(['llm_chat_backup'])
  })
})
