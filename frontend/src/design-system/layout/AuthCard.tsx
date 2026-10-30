import './auth-card.css'
import type { ReactNode } from 'react'

export interface AuthCardProps {
  /** Clerk's <SignIn/> or <SignUp/>, or a short message */
  children: ReactNode
  /** inside another page (the catalogue): no full-height centring */
  inline?: boolean
}

/** Centres a sign-in / sign-up form (or a short notice) on the app background. */
export function AuthCard({ children, inline = false }: AuthCardProps) {
  return <main className={`ds-auth${inline ? ' ds-auth--inline' : ''}`}>{children}</main>
}
