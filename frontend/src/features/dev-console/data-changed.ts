import { useEffect } from 'react'

/** "The indexed data changed" signal (a document was removed or merged, a run finished). Pages that show numbers about the
 *  data (Overview and the report tabs, kept alive while hidden) listen and reload, so no screen keeps old counts. */
const listeners = new Set<() => void>()

export function notifyDataChanged(): void {
  for (const fn of [...listeners]) fn()
}

export function useOnDataChanged(onChange: () => void): void {
  useEffect(() => {
    listeners.add(onChange)
    return () => { listeners.delete(onChange) }
  }, [onChange])
}
