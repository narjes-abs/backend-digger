import { describe, expect, it } from 'vitest'
import { roleOf } from './auth-logic'

describe('roleOf', () => {
  it('keeps the two real roles', () => {
    expect(roleOf({ role: 'developer' })).toBe('developer')
    expect(roleOf({ role: 'user' })).toBe('user')
  })
  it('treats a missing or unknown role as pending (not approved yet)', () => {
    expect(roleOf(undefined)).toBe('pending')
    expect(roleOf({})).toBe('pending')
    expect(roleOf({ role: 'admin' })).toBe('pending')
  })
})
