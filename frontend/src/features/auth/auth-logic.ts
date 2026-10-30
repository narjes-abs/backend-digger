/** Roles kept in a user's Clerk public metadata (`publicMetadata.role`). "pending" = an account the owner has not approved yet. */
export type Role = 'user' | 'developer' | 'pending'

/** Reads the role from public metadata; no role (or an unknown one) means the account is still waiting for the owner. */
export function roleOf(publicMetadata: unknown): Role {
  const role = (publicMetadata as { role?: unknown } | null | undefined)?.role
  return role === 'developer' || role === 'user' ? role : 'pending'
}
