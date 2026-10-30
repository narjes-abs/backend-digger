import { ClerkProvider } from '@clerk/react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

/** Sign-up is open but the owner approves each account, so "sign up" is worded as asking for access. */
const ACCESS_REQUEST_TEXT = {
  signIn: { start: { actionText: 'No access yet?', actionLink: 'Request access' } },
  signUp: {
    start: {
      title: 'Request access',
      subtitle: 'Make an account with your email. The owner lets you in afterwards.',
      actionText: 'Already approved?',
      actionLink: 'Sign in',
    },
  },
  formButtonPrimary: 'Continue',
}

/** Clerk navigates through react-router so sign-in steps stay inside the single-page app. */
export function ClerkWithRouter({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  return (
    <ClerkProvider
      afterSignOutUrl="/"
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      signInFallbackRedirectUrl="/"
      signUpFallbackRedirectUrl="/"
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      localization={ACCESS_REQUEST_TEXT}
    >
      {children}
    </ClerkProvider>
  )
}
