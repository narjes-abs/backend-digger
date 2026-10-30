// One place that adds the Clerk session token to every backend request.
// A component inside <ClerkProvider> registers the token getter once (see features/auth/AuthBridge.tsx).

type TokenGetter = () => Promise<string | null>

let getToken: TokenGetter | null = null
let onUnauthorized: (() => void) | null = null

/** Registers the token source and the 401 handler; returns a function that removes them. */
export function registerAuth(tokenGetter: TokenGetter, unauthorized: () => void): () => void {
  getToken = tokenGetter
  onUnauthorized = unauthorized
  return () => {
    if (getToken === tokenGetter) getToken = null
    if (onUnauthorized === unauthorized) onUnauthorized = null
  }
}

/** `fetch` with `Authorization: Bearer <token>` (when signed in); a 401 answer calls the registered handler. Works for streaming bodies too. */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  let token: string | null = null
  try {
    token = getToken ? await getToken() : null
  } catch {
    token = null
  }
  let sent = init
  if (token) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${token}`)
    sent = { ...init, headers }
  }
  const response = await fetch(input, sent)
  if (response.status === 401) onUnauthorized?.()
  return response
}
