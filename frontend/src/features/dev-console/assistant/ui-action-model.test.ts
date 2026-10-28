import { describe, expect, it } from 'vitest'
import { routeLabel } from './console-map'
import { describeUiAction, validateUiAction } from './ui-action-model'

describe('ui_action', () => {
  it('accepts well-formed actions', () => {
    expect(validateUiAction({ action: 'navigate', route: '/dev/evaluation?tab=compare' })).toEqual({ action: 'navigate', route: '/dev/evaluation?tab=compare', target: undefined, label: undefined })
    expect(validateUiAction({ action: 'highlight', target: 'eval-metric-faithfulness', label: ' Faithfulness ' })?.label).toBe('Faithfulness')
    expect(validateUiAction({ action: 'scroll', route: '/dev/logs', target: 'logs-entries' })?.action).toBe('scroll')
  })
  it('rejects outside routes, bad ids and incomplete actions', () => {
    expect(validateUiAction({ action: 'navigate', route: 'https://evil.example' })).toBeNull()
    expect(validateUiAction({ action: 'navigate', route: '//evil.example/dev/x' })).toBeNull()
    expect(validateUiAction({ action: 'highlight', target: 'x"] , body' })).toBeNull()
    expect(validateUiAction({ action: 'highlight' })).toBeNull()
    expect(validateUiAction({ action: 'navigate' })).toBeNull()
    expect(validateUiAction({ action: 'delete', target: 'a' })).toBeNull()
  })
  it('describes the chip from the console map', () => {
    expect(routeLabel('/dev/evaluation?tab=compare')).toBe('Evaluation › Compare (A/B)')
    expect(routeLabel('/dev/logs')).toBe('Logs')
    expect(routeLabel('/elsewhere')).toBeUndefined()
    expect(describeUiAction({ action: 'highlight', route: '/dev/evaluation?tab=compare', target: 'eval-verdict', label: 'Faithfulness' })).toBe('Went to Evaluation › Compare (A/B) · highlighted Faithfulness')
    expect(describeUiAction({ action: 'navigate', route: '/dev/logs?area=api' })).toBe('Went to Logs')
    expect(describeUiAction({ action: 'highlight', target: 'eval-verdict' })).toBe('Highlighted Verdict')
  })
})
