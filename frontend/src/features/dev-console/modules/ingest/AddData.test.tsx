import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AddData } from './AddData'

const props = { busy: false, onStart: () => {}, onDemo: () => {}, onAddUrl: async () => {}, onStartFiles: () => {} }

describe('AddData mock feed', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('shows Feed mock and Buggy chance in development', () => {
    vi.stubEnv('PROD', false)
    const h = renderToStaticMarkup(<AddData {...props} />)
    expect(h).toContain('Feed mock')
    expect(h).toContain('Buggy chance')
  })
  it('hides them in a production build, the upload stays', () => {
    vi.stubEnv('PROD', true)
    const h = renderToStaticMarkup(<AddData {...props} />)
    expect(h).not.toContain('Feed mock')
    expect(h).not.toContain('Buggy chance')
    expect(h).toContain('Start ingest')
  })
})
