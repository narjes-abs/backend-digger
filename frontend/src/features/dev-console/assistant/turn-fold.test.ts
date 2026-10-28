import { describe, expect, it } from 'vitest'
import type { AssistantEvent } from '../../../api/assistant-types'
import { emptyTurn, foldEvent, foldEvents } from './turn-fold'

describe('foldEvents', () => {
  const ev = (type: string, data: object) => ({ type, data }) as unknown as AssistantEvent
  it('builds text, tools, sources and follow-ups', () => {
    const t = foldEvents([
      ev('status', { label: 'Thinking' }),
      ev('tool_call', { call_id: 'c1', name: 'get_eval_run', args: { id: 'r1' } }),
      ev('tool_result', { call_id: 'c1', name: 'get_eval_run', ok: true, ms: 12, result: {} }),
      ev('source', { id: 's1', location: 'docs/evaluation-module.md' }),
      ev('source', { id: 's2', location: 'docs/evaluation-module.md' }),
      ev('token', { text: 'On this ' }),
      ev('token', { text: 'page' }),
      ev('done', { follow_ups: ['a', 'b', 'c', 'd'] }),
    ])
    expect(t.text).toBe('On this page')
    expect(t.tools).toEqual([{ id: 'c1', name: 'get_eval_run', args: { id: 'r1' }, state: 'ok', ms: 12, result: {} }])
    expect(t.sources).toHaveLength(1)
    expect(t.followUps).toEqual(['a', 'b', 'c'])
    expect(t.done).toBe(true)
    expect(t.status).toBe('')
  })
  it('marks failed tools and keeps unmatched results', () => {
    const t = foldEvents([ev('tool_call', { call_id: 'c1', name: 'x' }), ev('tool_result', { call_id: 'c1', ok: false }), ev('tool_result', { call_id: 'c2', name: 'y', ok: true })])
    expect(t.tools.map((x) => x.state)).toEqual(['failed', 'ok'])
  })
  it('stops on error and ignores unknown events', () => {
    const t = foldEvent(foldEvent(emptyTurn(), ev('error', { message: 'boom' })), ev('weird', {}))
    expect(t.error).toBe('boom')
    expect(t.done).toBe(true)
  })
})
