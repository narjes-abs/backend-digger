import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { createDevClient } from '../../api/dev-client'
import { backendLive } from '../../api/backend-status'
import { useBackendStatus } from './useBackendStatus'
import { Assistant } from './assistant'
import { PageContextProvider } from './assistant/page-context'
import { ConfirmDialog, isSliceLocked } from '../../design-system'
import { DevClientContext } from './context'
import { useAsync } from './hooks'
import { Icon } from './icons'
import { DesignSystemPage } from './DesignSystemPage'
import SourcesMapPage from './sources-map/SourcesMapPage'
import { RawLogViewer } from './RawLogViewer'
import { legacyReportsTarget, legacyVectorsTarget } from './legacy-routes'
import { DEV_MODULES } from './registry'
import { KeepAliveModules, railTarget, useKeepAlive, useScrollMemory } from './keep-alive'
import { readTheme, saveTheme, THEMES } from './theme'
import type { ThemeId } from './theme'
import '../../design-system/primitives.css'
import './dev-console.css'

/** Old Reports links (bookmarks, assistant answers) land on the tab that took over. */
function ReportsRedirect() {
  const { search } = useLocation()
  return <Navigate to={legacyReportsTarget(search)} replace />
}

/** Old Vector map links keep their ?focus= on the Data sources Overview (the map is part of it). */
function VectorsRedirect() {
  const { search } = useLocation()
  return <Navigate to={legacyVectorsTarget(search)} replace />
}

function Rail({ onNavigate, locations }: { onNavigate: () => void; locations: Parameters<typeof railTarget>[2] }) {
  const schema = useAsync((c) => c.getPipelineSchema())
  const current = schema.data?.current_slice
  return (
    <nav className="dc-rail" aria-label="Modules">
      {DEV_MODULES.map((m) => (
        <NavLink key={m.id} to={railTarget(m.route, m.id, locations)} className="dc-rail__item" onClick={onNavigate}>
          <Icon name={m.icon} />
          <span>{m.label}</span>
          {current && isSliceLocked(m.slice, current) && <span className="dc-tag dc-tag--slice" title={`Real backend lands in slice ${m.slice}`}>{m.slice}</span>}
        </NavLink>
      ))}
      <NavLink to="/dev/design-system" className="dc-rail__item dc-rail__item--bottom" onClick={onNavigate}>
        <Icon name="designsystem" />
        <span>Design system</span>
      </NavLink>
    </nav>
  )
}

function NotFound() {
  return (
    <div className="dc-page">
      <div className="dc-card dc-empty">
        <p>This page does not exist.</p>
        <Link to="/dev/overview" className="dc-link">Go to the overview</Link>
      </div>
    </div>
  )
}

export default function DevConsole() {
  const client = useMemo(() => createDevClient(), [])
  const [theme, setTheme] = useState<ThemeId>(readTheme)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetKey, setResetKey] = useState(0)
  const location = useLocation()
  const keep = useKeepAlive(location, DEV_MODULES)
  const mainRef = useRef<HTMLElement>(null)
  const scroll = useScrollMemory(mainRef, keep.activeId ?? '')
  const { status } = useBackendStatus()
  const live = backendLive(status)
  const envLabel = live ? 'LIVE' : 'DEMO DATA'
  const envTip = live
    ? 'LIVE: the backend is online and this console reads real data from the developer API.'
    : 'DEMO DATA: the backend is offline or the real API is off, so pages show built-in demo data.'

  useEffect(() => saveTheme(theme), [theme])
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  function doReset() {
    client.reset()
    setConfirmReset(false)
    keep.reset()
    setResetKey((k) => k + 1) // remounts the modules so they reload fresh data
  }

  return (
    <DevClientContext.Provider value={client}>
      <PageContextProvider>
      <div className={`dc${menuOpen ? ' is-menu-open' : ''}`}>
        <header className="dc-top">
          <button type="button" className="dc-menu-btn" aria-label="Menu" aria-expanded={menuOpen} aria-controls="dc-rail-wrap" onClick={() => setMenuOpen((o) => !o)}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
          </button>
          <Link to="/dev" className="dc-brand">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className="dc-brand__mark">
              <circle cx="12" cy="12" r="4" fill="currentColor" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <span>Backend Digger</span>
            <span className="dc-brand__sub">Developer console</span>
          </Link>
          <span className="dc-env" title={envTip}>{envLabel}</span>
          <div className="dc-top__right">
            <div className="dc-seg" role="group" aria-label="Theme">
              {THEMES.map((t) => (
                <button key={t.id} type="button" className="dc-seg__btn" aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>{t.label}</button>
              ))}
            </div>
            <button type="button" className="dc-btn dc-btn--sm" onClick={() => setConfirmReset(true)}>Reset demo data</button>
            <Link to="/" className="dc-btn dc-btn--sm">Open chat</Link>
          </div>
        </header>
        <div className="dc-body">
          <div id="dc-rail-wrap" className="dc-rail-wrap">
            <Rail onNavigate={() => setMenuOpen(false)} locations={keep.locations} />
          </div>
          <button type="button" className="dc-scrim" aria-label="Close menu" tabIndex={-1} onClick={() => setMenuOpen(false)} />
          <main className="dc-main" ref={mainRef} onScroll={scroll.onScroll}>
            <Routes key={resetKey}>
              <Route index element={<Navigate to="overview" replace />} />
              <Route path="logs/raw/:area" element={<RawLogViewer />} />
              <Route path="reports/*" element={<ReportsRedirect />} />
              <Route path="vectors/*" element={<VectorsRedirect />} />
              <Route path="design-system" element={<DesignSystemPage />} />
              <Route path="sources-map" element={<SourcesMapPage />} />
              {/* the modules themselves are kept mounted below; here they only claim their paths so NotFound stays away */}
              {DEV_MODULES.map((m) => <Route key={m.id} path={`${m.route}/*`} element={null} />)}
              <Route path="*" element={<NotFound />} />
            </Routes>
            <KeepAliveModules key={resetKey} modules={DEV_MODULES} locations={keep.locations} activeId={keep.activeId} />
          </main>
        </div>
        <ConfirmDialog open={confirmReset} title="Reset demo data?" confirmLabel="Reset" danger onConfirm={doReset} onCancel={() => setConfirmReset(false)}>
          Profiles, the last ingest run and added sources go back to the mock files. Theme and chat settings are kept.
        </ConfirmDialog>
        <Assistant />
      </div>
      </PageContextProvider>
    </DevClientContext.Provider>
  )
}
