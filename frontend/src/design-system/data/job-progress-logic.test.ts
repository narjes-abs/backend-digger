import { describe, expect, it } from 'vitest'
import { jobPercent, jobSentence, jobTagText } from './job-progress-logic'

const c = (over: Partial<Parameters<typeof jobSentence>[0]>) => ({ state: 'running' as const, total: 1149, done: 320, failed: 0, left: 829, ...over })

describe('jobSentence', () => {
  it('says Queued while nothing has finished yet', () => {
    expect(jobSentence(c({ state: 'queued', done: 0, left: 1149 }))).toBe('Queued 1149 - 0 done, 1149 left')
  })
  it('says Running once work has started, also for a job still marked queued with progress', () => {
    expect(jobSentence(c({}))).toBe('Running 1149 - 320 done, 829 left')
    expect(jobSentence(c({ state: 'queued' }))).toBe('Running 1149 - 320 done, 829 left')
  })
  it('adds the failed count while it runs', () => {
    expect(jobSentence(c({ failed: 3, left: 826 }))).toBe('Running 1149 - 320 done, 826 left, 3 failed')
  })
  it('puts the noun after the total', () => {
    expect(jobSentence(c({ noun: 'actions' }))).toBe('Running 1149 actions - 320 done, 829 left')
  })
  it('ends with Done, naming the failures when there are any', () => {
    expect(jobSentence(c({ state: 'done', done: 1149, left: 0 }))).toBe('Done - 1149 done')
    expect(jobSentence(c({ state: 'done_with_failures', done: 1146, failed: 3, left: 0 }))).toBe('Done - 1146 done, 3 failed')
  })
})

describe('jobTagText', () => {
  it('names the state in one word, with the failed count when it ended with failures', () => {
    expect(jobTagText({ state: 'queued', done: 0, failed: 0 })).toBe('queued')
    expect(jobTagText({ state: 'running', done: 1, failed: 0 })).toBe('running')
    expect(jobTagText({ state: 'done', done: 5, failed: 0 })).toBe('done')
    expect(jobTagText({ state: 'done_with_failures', done: 5, failed: 3 })).toBe('done, 3 failed')
  })
})

describe('jobPercent', () => {
  it('rounds to whole percent and stays within 0 to 100', () => {
    expect(jobPercent(320, 1149)).toBe(28)
    expect(jobPercent(5, 0)).toBe(0)
    expect(jobPercent(9, 3)).toBe(100)
  })
})
