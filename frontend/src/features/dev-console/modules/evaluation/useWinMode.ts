import { useState } from 'react'
import type { WinMode } from './compare-engine'

/** Win type: controlled by the parent when it passes `mode`, else kept here. */
export function useWinMode(modeProp?: WinMode, onMode?: (m: WinMode) => void): [WinMode, (m: WinMode) => void] {
  const [state, setState] = useState<WinMode>('top')
  return [modeProp ?? state, (m) => { setState(m); onMode?.(m) }]
}
