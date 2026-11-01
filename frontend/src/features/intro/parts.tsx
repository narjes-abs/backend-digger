import './intro.css'
import type { ReactNode } from 'react'
import { useAuth } from '@clerk/react'
import { Link } from 'react-router-dom'
import { FeatureCard, Hero, Tile, TileGrid } from '../../design-system'
import { BRAND, BUTTONS, CHAT, CLOSING, DEV, FOOTER, HERO, TILES, TRUST } from './content'
import { ChatDemo } from './ChatDemo'
import { DevDemo } from './DevDemo'
import { heroMode } from './intro-logic'
import { TrustDemo } from './TrustDemo'


function Glyph({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
}
const GLYPH: Record<string, string> = {
  ask: 'M21 12a8 8 0 0 1-11.5 7.2L4 20l1-4.5A8 8 0 1 1 21 12z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  tune: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M6 15v4',
  measure: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  crag: 'M12 3l8 3v6c0 4.5-3.2 7.7-8 9-4.8-1.3-8-4.5-8-9V6z',
  scan: 'M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M4 12h16',
  backup: 'M4 8h13l-3-3M20 16H7l3 3',
  eval: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  play: 'M7 4l13 8-13 8z',
  maps: 'M12 4a2 2 0 1 0 0 .01M5 18a2 2 0 1 0 0 .01M19 18a2 2 0 1 0 0 .01M11 6.5L6 16M13 6.5l5 9.5',
  cost: 'M12 3v18M16 8c-1-1.500-2.500-2-4-2-2 0-3.500 1-3.500 2.500 0 3.500 7.500 1.500 7.500 5 0 1.500-1.500 2.500-4 2.500-1.500 0-3-.5-4-2',
  model: 'M4 7h16M4 12h16M4 17h16M8 5v4M15 10v4M10 15v4',
}
const icon = (k: string) => <Glyph d={GLYPH[k] ?? GLYPH.ask} />

/** Page frame. */
export function IntroPage({ children }: { children: ReactNode }) {
  return <div className="intro">{children}</div>
}

/** Hero buttons: sign-in pair, or Open chat for a signed-in visitor. Renders when Clerk is not loaded too. */
export function Actions() {
  const { isLoaded, isSignedIn } = useAuth()
  if (heroMode(isLoaded, isSignedIn) === 'open-chat') return <Link to="/" className="dc-btn dc-btn--primary">{BUTTONS.openChat}</Link>
  return (
    <>
      <Link to="/sign-in" className="dc-btn dc-btn--primary">{BUTTONS.signIn}</Link>
      <Link to="/sign-up" className="dc-btn">{BUTTONS.request}</Link>
    </>
  )
}

/* ---------- mockups: design-system pieces, invented text, no real data ---------- */

export function ChatVisual() {
  return <ChatDemo />
}

export function TrustVisual() {
  return <TrustDemo />
}

export function DevVisual() {
  return <DevDemo />
}

/* ---------- sections ---------- */

/** Top bar: the same crosshair mark and name as the chat page, so the product is named before anything else. */
export function BrandBar() {
  return (
    <header className="intro-brand">
      <span className="intro-brand__name">
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" className="intro-brand__mark">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        {BRAND}
      </span>
    </header>
  )
}

export function HeroBlock() {
  return (
    <Hero tag={HERO.tag} title={HERO.title} actions={<Actions />}>
      <span className="intro-hook">{HERO.hook}</span>
      <span className="intro-desc">{HERO.text}</span>
    </Hero>
  )
}

export function TileBlock() {
  return (
    <section aria-label="What it does">
      <TileGrid>
        {TILES.map((t) => <FeatureCard key={t.key} tone={t.tone} icon={icon(t.key)} title={t.title}>{t.text}</FeatureCard>)}
      </TileGrid>
    </section>
  )
}

/** Text next to a visual. `size` sets how much room it takes: lg is the biggest, md the second. */
export function Block({ tag, title, text, visual, flip, size = 'sm', className = '', children }: { tag: string; title: string; text?: string; visual: ReactNode; flip?: boolean; size?: 'sm' | 'md' | 'lg'; className?: string; children?: ReactNode }) {
  return (
    <section className={`intro-block-host ${className}`.trim()} aria-label={title}>
      <div className={`intro-block intro-block--${size}${flip ? ' intro-block--flip' : ''}`}>
        <div className="intro-block__copy">
          <span className="dc-tag">{tag}</span>
          <h2 className="intro-h2">{title}</h2>
          {text && <p className="intro-lead">{text}</p>}
          {children}
        </div>
        <div className="intro-block__visual">{visual}</div>
      </div>
    </section>
  )
}

export function ChatBlock({ flip }: { flip?: boolean }) {
  return (
    <Block size="lg" flip={flip} tag={CHAT.tag} title={CHAT.title} text={CHAT.text} visual={<ChatVisual />}>
      <dl className="intro-rows">
        {CHAT.rows.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>“{r.text}”</dd></div>)}
      </dl>
    </Block>
  )
}

export function TrustBlock({ flip }: { flip?: boolean }) {
  return (
    <Block size="lg" className="intro-trust" flip={flip} tag={TRUST.tag} title={TRUST.title} visual={<TrustVisual />}>
      <ul className="intro-items">
        {TRUST.items.map((i) => <li key={i.key}><span className="intro-items__icon" style={{ color: `var(--chart-${i.tone})` }}>{icon(i.key)}</span><div><strong>{i.title}</strong><p>{i.text}</p></div></li>)}
      </ul>
    </Block>
  )
}

export function DevBlock({ flip }: { flip?: boolean }) {
  return (
    <Block size="lg" className="intro-dev" flip={flip} tag={DEV.tag} title={DEV.title} text={DEV.text} visual={<DevVisual />}>
      <dl className="intro-rows">
        {DEV.rows.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.text}</dd></div>)}
      </dl>
      <div className="intro-winner-line"><strong>{DEV.winner.label}</strong>{DEV.winner.lines.map((l) => <p key={l}>{l}</p>)}</div>
    </Block>
  )
}

export function ClosingBlock() {
  return (
    <>
      <section className="intro-cta-host" aria-label="Get started">
        <Tile className="intro-cta">
          <h2 className="intro-h2">{CLOSING.title}</h2>
          <p className="intro-lead">{CLOSING.text}</p>
          <div className="ds-hero__actions"><Actions /></div>
        </Tile>
      </section>
      <footer className="intro-footer">{FOOTER}</footer>
    </>
  )
}
