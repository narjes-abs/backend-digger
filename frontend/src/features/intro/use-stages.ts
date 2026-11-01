import { useEffect, useState } from 'react'

const reduced = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Plays stages one after another, replacing the previous one, and loops. Picking a stage by hand jumps there and the loop carries on from it. */
export function useStages(count: number, ms = 5000) {
  const still = reduced()
  const [i, setI] = useState(still ? count - 1 : 0)
  useEffect(() => {
    if (still) return
    const t = setTimeout(() => setI((x) => (x + 1) % count), i === count - 1 ? ms * 1.6 : ms)
    return () => clearTimeout(t)
  }, [i, still, count, ms])
  return { i, pick: setI }
}

/** Counts 0..count-1 while `active` (one step per `ms`), stays on the last step, and restarts from 0 whenever it becomes active again. */
export function useTicker(active: boolean, count: number, ms: number) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setN((x) => Math.min(x + 1, count - 1)), ms)
    return () => { clearInterval(t); setN(0) }
  }, [active, count, ms])
  return active ? n : 0
}
