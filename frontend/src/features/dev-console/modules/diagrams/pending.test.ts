import { describe, expect, it } from 'vitest'
import { countPending } from './pending'

describe('countPending', () => {
  it('counts open items above the Done heading', () => {
    const md = '# Pending\n\n- [ ] one\n\n- [ ] two\n- [x] closed\n\n## Done\n\n- [ ] ignored\n'
    expect(countPending(md)).toBe(2)
  })
  it('counts everything when there is no Done heading', () => {
    expect(countPending('- [ ] a\n- [ ] b\r\n- [ ] c')).toBe(3)
  })
  it('is zero for an empty file or indented/example lines', () => {
    expect(countPending('')).toBe(0)
    expect(countPending('  - [ ] indented\n`- [ ] YYYY` format')).toBe(0)
  })
})
