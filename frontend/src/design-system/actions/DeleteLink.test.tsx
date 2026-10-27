import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DeleteLink } from './DeleteLink'

describe('DeleteLink', () => {
  it('is one labelled red-text button; the confirm dialog stays closed until clicked', () => {
    const h = renderToStaticMarkup(<DeleteLink name="run-1" noun="run" onConfirm={() => {}} />)
    expect(h).toContain('aria-label="Delete run run-1"')
    expect(h).toContain('ds-delete-link')
    expect(h).not.toMatch(/<dialog[^>]* open/)
  })
  it('is disabled while busy', () => {
    expect(renderToStaticMarkup(<DeleteLink name="r" busy onConfirm={() => {}} />)).toContain('disabled')
  })
})
