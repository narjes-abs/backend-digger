import { describe, expect, it } from 'vitest'
import { exportTestsetJson, fromForm, nextId, parseTestsetJson, toForm, validateTestset } from './testset-form'

describe('test set editing', () => {
  const q = { id: 'q1', question: 'How?', expected_apis: ['POST /a', 'GET /b'], expected_sources: ['a.md'], reference: 'ref', expected_tool: null, expected_tools: null, tags: ['x'] }
  it('form round trip', () => {
    expect(fromForm(toForm(q))).toEqual(q)
    expect(fromForm({ id: ' q2 ', question: ' Q ', apis: ' a , ,b', sources: '', reference: '', tags: '', expected_tool: null, tools: '' }).expected_apis).toEqual(['a', 'b'])
  })
  it('validation: required and unique ids', () => {
    const f = toForm(q)
    expect(validateTestset([f]).size).toBe(0)
    const v = validateTestset([f, { ...f }, { ...f, id: '', question: '' }])
    expect(v.get(0)).toEqual(['id must be unique'])
    expect(v.get(2)).toEqual(['id is required', 'question is required'])
  })
  it('next id skips taken ones', () => {
    expect(nextId([{ id: 'q1' }, { id: 'q3' }])).toBe('q4')
    expect(nextId([])).toBe('q1')
  })
  it('import and export', () => {
    expect(parseTestsetJson(exportTestsetJson([q]))).toEqual([q])
    expect(parseTestsetJson('{"questions":[{"question":"Hi"}]}')).toEqual([{ id: 'q1', question: 'Hi', expected_apis: [], expected_sources: [], reference: '', expected_tool: null, expected_tools: null, tags: [] }])
    expect(() => parseTestsetJson('nope')).toThrow('not valid JSON')
    expect(() => parseTestsetJson('{}')).toThrow('list')
    expect(() => parseTestsetJson('[{"id":"a"}]')).toThrow('no question')
    expect(() => parseTestsetJson('[1]')).toThrow('not an object')
  })
})
