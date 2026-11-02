import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProgressBar } from './ProgressBar'

describe('ProgressBar', () => {
  it('exposes now, min and max and shows label and detail', () => {
    const h = renderToStaticMarkup(<ProgressBar label="Documents removed" value={12} max={40} detail="Deleting" />)
    expect(h).toContain('role="progressbar"')
    expect(h).toContain('aria-valuenow="12"')
    expect(h).toContain('aria-valuemin="0"')
    expect(h).toContain('aria-valuemax="40"')
    expect(h).toContain('aria-label="Documents removed"')
    expect(h).toContain('width:30%')
    expect(h).toContain('Deleting')
  })
  it('is indeterminate without a value when max is 0', () => {
    const h = renderToStaticMarkup(<ProgressBar label="Waiting" value={0} max={0} />)
    expect(h).toContain('role="progressbar"')
    expect(h).not.toContain('aria-valuenow')
    expect(h).toContain('ds-progress__track--indeterminate')
  })
  it('keeps the value inside 0..max', () => {
    expect(renderToStaticMarkup(<ProgressBar label="x" value={9} max={4} />)).toContain('aria-valuenow="4"')
  })
})
