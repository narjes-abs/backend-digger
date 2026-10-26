import { createContext, useContext } from 'react'
import type { DevClient } from '../../api/dev-types'

export const DevClientContext = createContext<DevClient | null>(null)

/** The DevClient of the console. Modules call this; they never import dev-client.ts themselves. */
export function useDevClient(): DevClient {
  const c = useContext(DevClientContext)
  if (!c) throw new Error('useDevClient must be used inside <DevConsole>')
  return c
}
