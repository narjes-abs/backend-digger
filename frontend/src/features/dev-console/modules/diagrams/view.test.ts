import { describe, expect, it } from 'vitest'
import { clampScale, fitView, zoomAt } from './view'

describe('fitView', () => {
  it('shrinks a large image to fit and centres it', () => {
    const v = fitView({ w: 500, h: 400 }, { w: 1000, h: 400 })
    expect(v.scale).toBe(0.5)
    expect(v.x).toBe(0)
    expect(v.y).toBe(100)
  })
  it('does not enlarge a small image', () => {
    expect(fitView({ w: 500, h: 400 }, { w: 100, h: 100 }).scale).toBe(1)
  })
})

describe('zoomAt', () => {
  it('keeps the point under the cursor fixed', () => {
    const v = zoomAt({ scale: 1, x: 10, y: 20 }, 2, 110, 120)
    expect(v.scale).toBe(2)
    expect(110 - v.x).toBe((110 - 10) * 2)
  })
  it('clamps the scale', () => {
    expect(clampScale(100)).toBe(8)
    expect(zoomAt({ scale: 8, x: 0, y: 0 }, 2, 0, 0).scale).toBe(8)
  })
})
