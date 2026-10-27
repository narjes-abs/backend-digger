/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./layout.css', import.meta.url), 'utf8')

describe('layout.css balanced columns', () => {
  it('keeps the 12px gap between stacked tiles: the margin rule must out-rank the `.ds-grid > .ds-tile { margin: 0 }` reset', () => {
    // one class is not enough: `.ds-grid--balanced > *` (0,1,0) loses to `.ds-grid > .ds-tile` (0,2,0) and tiles touch vertically
    expect(css).toMatch(/\.ds-grid\.ds-grid--balanced > \*\s*\{[^}]*margin: 0 0 12px/)
    expect(css).not.toMatch(/(^|[^.\w-])\.ds-grid--balanced > \*\s*\{[^}]*margin/m)
  })
})
