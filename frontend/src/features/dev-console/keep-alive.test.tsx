// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeepAliveModules, moduleIdAt, railTarget, useKeepAlive, useModuleActive, useOnActivate } from './keep-alive'

const mounts = { a: 0, unmounts: 0 }
const activated = vi.fn()
let go: (to: string) => void = () => {}
let hiddenNavigate: () => void = () => {}

function A() {
  const [text, setText] = useState('')
  const [params] = useSearchParams()
  const active = useModuleActive()
  const navigate = useNavigate()
  useState(() => { mounts.a += 1 })
  useOnActivate(activated)
  hiddenNavigate = () => navigate('/dev/a?moved=1', { replace: true })
  return (
    <div>
      <input aria-label="a-input" value={text} onChange={(e) => setText(e.target.value)} />
      <span data-testid="a-params">{params.get('x') ?? 'none'}</span>
      <span data-testid="a-active">{String(active)}</span>
    </div>
  )
}
function B() { return <p>page b</p> }

const MODULES = [
  { id: 'a', route: 'a', component: A },
  { id: 'b', route: 'b', component: B },
]

function Harness() {
  const location = useLocation()
  const navigate = useNavigate()
  go = (to) => navigate(to)
  const keep = useKeepAlive(location, MODULES)
  return (
    <>
      <span data-testid="loc">{location.pathname + location.search}</span>
      <span data-testid="rail-a">{railTarget('a', 'a', keep.locations)}</span>
      <Routes>
        <Route path="logs/raw/:area" element={<p>raw log</p>} />
        {MODULES.map((m) => <Route key={m.id} path={`${m.route}/*`} element={null} />)}
      </Routes>
      <KeepAliveModules modules={MODULES} locations={keep.locations} activeId={keep.activeId} />
    </>
  )
}

function setup(start = '/dev/a?x=1') {
  render(<MemoryRouter initialEntries={[start]}><Routes><Route path="/dev/*" element={<Harness />} /></Routes></MemoryRouter>)
}
const visit = (to: string) => act(() => go(to))

afterEach(() => { cleanup(); mounts.a = 0; activated.mockClear() })

describe('keep-alive modules', () => {
  it('mounts a module only on its first visit', () => {
    setup()
    expect(screen.queryByText('page b')).toBeNull()
    visit('/dev/b')
    expect(screen.getByText('page b')).toBeTruthy()
  })

  it('keeps the module mounted and its state when another tab is shown, and hides it', () => {
    setup()
    fireEvent.change(screen.getByLabelText('a-input'), { target: { value: 'unsaved edit' } })
    visit('/dev/b')
    const wrap = document.querySelector('[data-module="a"]') as HTMLElement
    expect(wrap.hidden).toBe(true)
    expect((document.querySelector('[data-module="b"]') as HTMLElement).hidden).toBe(false)
    visit('/dev/a?x=1')
    expect(wrap.hidden).toBe(false)
    expect((screen.getByLabelText('a-input') as HTMLInputElement).value).toBe('unsaved edit')
    expect(mounts.a).toBe(1)
  })

  it('shows a hidden module the location it was left at, not the one of the visible tab', () => {
    setup('/dev/a?x=1')
    visit('/dev/b?x=other')
    expect(screen.getByTestId('a-params').textContent).toBe('1')
    expect(screen.getByTestId('a-active').textContent).toBe('false')
    expect(screen.getByTestId('rail-a').textContent).toBe('/dev/a?x=1') // the rail returns to where the tab was left
  })

  it('follows deep links into a module that is already mounted', () => {
    setup('/dev/a?x=1')
    visit('/dev/b')
    visit('/dev/a?x=2')
    expect(screen.getByTestId('a-params').textContent).toBe('2')
    expect(mounts.a).toBe(1)
  })

  it('tells the module when it comes back, but not on its first show', () => {
    setup()
    expect(activated).not.toHaveBeenCalled()
    visit('/dev/b')
    expect(activated).not.toHaveBeenCalled()
    visit('/dev/a?x=1')
    expect(activated).toHaveBeenCalledTimes(1)
  })

  it('does not let a hidden module change the address bar', () => {
    setup()
    visit('/dev/b')
    act(() => hiddenNavigate())
    expect(screen.getByTestId('loc').textContent).toBe('/dev/b')
    visit('/dev/a?x=1')
    act(() => hiddenNavigate())
    expect(screen.getByTestId('loc').textContent).toBe('/dev/a?moved=1')
  })

  it('hides every module on a non-module page such as a raw log', () => {
    setup()
    visit('/dev/logs/raw/api')
    expect(screen.getByText('raw log')).toBeTruthy()
    expect((document.querySelector('[data-module="a"]') as HTMLElement).hidden).toBe(true)
  })
})

describe('moduleIdAt', () => {
  it('maps paths to module ids', () => {
    expect(moduleIdAt('/dev/a', MODULES)).toBe('a')
    expect(moduleIdAt('/dev/b/deep/path', MODULES)).toBe('b')
    expect(moduleIdAt('/dev/logs/raw/api', [{ id: 'logs', route: 'logs' }])).toBeUndefined()
    expect(moduleIdAt('/dev/design-system', MODULES)).toBeUndefined()
    expect(moduleIdAt('/chat', MODULES)).toBeUndefined()
  })
})
