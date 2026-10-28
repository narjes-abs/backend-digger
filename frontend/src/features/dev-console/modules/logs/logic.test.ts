import { describe, expect, it } from 'vitest'
import { rawWindowStart, tailStart } from './logic'

describe('raw windows', () => {
  it('puts context above the target and stays inside the file', () => {
    expect(rawWindowStart(1000, 5000)).toBe(700)
    expect(rawWindowStart(10, 5000)).toBe(1)
    expect(rawWindowStart(4990, 5000)).toBe(3001)
    expect(rawWindowStart(50, 100)).toBe(1)
  })
  it('tail starts so the last lines fit', () => {
    expect(tailStart(5000)).toBe(3001)
    expect(tailStart(100)).toBe(1)
  })
})
