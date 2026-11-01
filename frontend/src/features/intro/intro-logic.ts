/** Hero buttons: a signed-in visitor gets "Open chat"; everyone else (including while Clerk is still loading) gets the sign-in buttons. */
export function heroMode(isLoaded: boolean, isSignedIn: boolean | undefined): 'open-chat' | 'sign-in' {
  return isLoaded && isSignedIn ? 'open-chat' : 'sign-in'
}
