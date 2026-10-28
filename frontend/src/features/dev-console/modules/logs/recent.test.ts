import { describe, expect, it } from 'vitest'
import { pushRecent } from './recent'

describe('recent queries', () => {
  it('keeps the last 8 distinct recent queries, newest first', () => {
    let r: string[] = []
    for (let i = 0; i < 10; i++) r = pushRecent(r, `q${i}`)
    r = pushRecent(r, 'q5')
    expect(r).toHaveLength(8)
    expect(r[0]).toBe('q5')
    expect(r.filter((x) => x === 'q5')).toHaveLength(1)
    expect(pushRecent(r, '  ')).toBe(r)
  })
})
