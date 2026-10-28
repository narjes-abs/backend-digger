import { describe, expect, it } from 'vitest'
import { metricStatus, targetText } from './metric-catalog'

describe('status by thresholds', () => {
  it('faithfulness: >= 0.8 good, < 0.6 bad', () => {
    expect(metricStatus('faithfulness', 0.8)).toBe('good')
    expect(metricStatus('faithfulness', 0.7)).toBe('warn')
    expect(metricStatus('faithfulness', 0.6)).toBe('warn')
    expect(metricStatus('faithfulness', 0.59)).toBe('bad')
  })
  it('context metrics: < 0.5 is bad, >= 0.7 is good (same as backend compare.py)', () => {
    expect(metricStatus('context_recall', 0.49)).toBe('bad')
    expect(metricStatus('context_precision', 0.69)).toBe('warn')
    expect(metricStatus('context_precision', 0.7)).toBe('good')
  })
  it('null and unknown have no status', () => {
    expect(metricStatus('faithfulness', null)).toBeNull()
    expect(metricStatus('nope', 0.5)).toBeNull()
    expect(targetText('faithfulness')).toContain('0.80')
  })
})
