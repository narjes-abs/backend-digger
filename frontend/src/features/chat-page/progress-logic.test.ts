import { describe, expect, it } from 'vitest'
import type { ChatEvent, StatusData } from '../../api/types'
import { FIRST_LINE, MAX_VISIBLE, PROGRESS_LINES, progressLine, pushProgress } from './progress-logic'

const status = (data: StatusData): ChatEvent => ({ v: 1, session_id: 's', seq: 0, type: 'status', data })

describe('progressLine', () => {
  it('words every step for the user, without jargon', () => {
    for (const line of Object.values(PROGRESS_LINES)) {
      expect(line).not.toMatch(/retriev|embed|tool|rerank|vector|llm/i)
    }
    expect(progressLine({ stage: 'retrieving', step: 'rephrase', label: 'x' })).toBe('Rephrasing your question')
  })
  it('falls back by stage when the step is missing, never showing the raw label', () => {
    expect(progressLine({ stage: 'writing', label: 'Writing the answer' })).toBe(PROGRESS_LINES.write)
    expect(progressLine({ stage: 'calling_tool', label: 'Calling find_api' })).toBe(PROGRESS_LINES.search)
    expect(progressLine({ stage: 'thinking', label: 'Comparing 9 candidate matches' })).toBe(PROGRESS_LINES.compare)
  })
})

describe('pushProgress', () => {
  it('appends, skips a repeat, ignores other events and keeps the last three', () => {
    let lines = [FIRST_LINE]
    lines = pushProgress(lines, status({ stage: 'retrieving', step: 'understand', label: '' }))
    lines = pushProgress(lines, status({ stage: 'retrieving', step: 'understand', label: '' }))
    expect(lines).toEqual([FIRST_LINE, PROGRESS_LINES.understand])
    expect(pushProgress(lines, { v: 1, session_id: 's', seq: 1, type: 'token', data: { text: 'a' } })).toBe(lines)
    for (const step of ['search', 'compare', 'check'] as const) lines = pushProgress(lines, status({ stage: 'thinking', step, label: '' }))
    expect(lines).toHaveLength(MAX_VISIBLE)
    expect(lines[MAX_VISIBLE - 1]).toBe(PROGRESS_LINES.check)
  })
})
