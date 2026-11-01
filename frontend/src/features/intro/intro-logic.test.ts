import { describe, expect, it } from 'vitest'
import { heroMode } from './intro-logic'

describe('intro logic', () => {
  it('shows Open chat only for a loaded, signed-in visitor', () => {
    expect(heroMode(true, true)).toBe('open-chat')
    expect(heroMode(true, false)).toBe('sign-in')
    expect(heroMode(false, true)).toBe('sign-in')
    expect(heroMode(false, undefined)).toBe('sign-in')
  })
})
