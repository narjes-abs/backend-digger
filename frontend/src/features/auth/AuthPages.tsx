import { SignIn, SignUp } from '@clerk/react'
import { AuthCard, authAppearance } from '../../design-system'

export function SignInPage() {
  return (
    <AuthCard>
      <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" appearance={authAppearance} />
    </AuthCard>
  )
}

/** Open sign-up: anyone can make an account, but it stays "pending" until the owner approves it (console, Access). */
export function SignUpPage() {
  return (
    <AuthCard>
      <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" appearance={authAppearance} />
    </AuthCard>
  )
}
