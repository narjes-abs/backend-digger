import { describe, expect, it } from 'vitest'
import { phaseGroups, phaseOf, stepPhases } from './phases'

describe('phases', () => {
  it('puts the RAGAs context metrics in Retrieval and unknown metrics in Other', () => {
    expect(phaseOf('hit_at_k')).toBe('retrieval')
    expect(phaseOf('context_precision')).toBe('retrieval')
    expect(phaseOf('faithfulness')).toBe('generation')
    expect(phaseOf('semantic_similarity')).toBe('generation')
    expect(phaseOf('factual_correctness')).toBe('generation')
    expect(phaseOf('selection_accuracy')).toBe('tools')
    expect(phaseOf('brand_new_metric')).toBe('other')
  })
  it('groups the shared metrics by phase in a fixed order and skips empty phases', () => {
    expect(phaseGroups({ shared_metrics: ['faithfulness', 'hit_at_k', 'new_one'] }).map((p) => [p.id, p.metrics])).toEqual([['retrieval', ['hit_at_k']], ['generation', ['faithfulness']], ['other', ['new_one']]])
  })
  it('maps pipeline steps to their evaluation phases', () => {
    expect(stepPhases('retrieval')).toEqual(['retrieval'])
    expect(stepPhases('agent')).toEqual(['generation', 'tools'])
    expect(stepPhases('answer_check')).toEqual(['check'])
    expect(stepPhases('chunking')).toEqual([])
  })
})
