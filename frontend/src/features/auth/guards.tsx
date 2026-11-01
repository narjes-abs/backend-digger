import { useState } from 'react'
import type { ReactNode } from 'react'
import { useAuth, useClerk, useUser } from '@clerk/react'
import { Link, Navigate } from 'react-router-dom'
import { AccessPending, AuthCard, Callout, actionLinkClass } from '../../design-system'
import { roleOf } from './auth-logic'

/** Signed-out visitors go to the homepage (the intro page, which links to sign-in); an account the owner has not approved yet waits; `role="developer"` also needs that role. */
export function RequireAuth({ role, children }: { role?: 'developer'; children: ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth()
  const { user } = useUser()
  const { signOut } = useClerk()
  const [checking, setChecking] = useState(false)
  if (!isLoaded) return null
  if (!isSignedIn) return <Navigate to="/" replace />
  const mine = roleOf(user?.publicMetadata)
  if (mine === 'pending') {
    return (
      <AuthCard>
        <AccessPending
          email={user?.primaryEmailAddress?.emailAddress}
          checking={checking}
          onBack={() => { void signOut({ redirectUrl: '/sign-in' }) }}
          onCheck={() => { setChecking(true); void Promise.resolve(user?.reload()).finally(() => setChecking(false)) }}
        />
      </AuthCard>
    )
  }
  if (role === 'developer' && mine !== 'developer') {
    return (
      <AuthCard>
        <Callout tone="bad" role="alert" actions={<Link to="/" className={actionLinkClass()}>Open chat</Link>}>
          You do not have access to the developer console.
        </Callout>
      </AuthCard>
    )
  }
  return <>{children}</>
}
