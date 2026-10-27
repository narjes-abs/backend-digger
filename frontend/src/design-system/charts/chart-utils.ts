import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import type { Tone } from '../../api/dev-types'

export type { Tone }

/** CSS colour (a token reference) for a tone. */
export function toneVar(tone: Tone): string {
  if (typeof tone === 'number') return `var(--chart-${tone})`
  if (tone === 'muted') return 'var(--text-faint)'
  return `var(--${tone})`
}

/** Default tone of the i-th series. */
export function seriesTone(i: number): Tone {
  return ((i % 6) + 1) as Tone
}

/** Colour of the i-th series for ANY number of series: hues step by the golden angle so neighbours always differ; saturation and
 *  lightness are theme tokens (--run-s, --run-l). Use seriesStyle() on the element, then the .chart-series / .chart__swatch--series classes. */
export const seriesColor = (i: number): string => `hsl(${Math.round((i * 137.508 + 215) % 360)} var(--run-s) var(--run-l))`
export const seriesStyle = (i: number): CSSProperties => ({ '--series': seriesColor(i) } as CSSProperties)

/** Measured width of an element, updated on resize (falls back to `initial` before the first measure). */
export function useElementWidth<T extends HTMLElement>(initial = 320): [RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(initial)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(Math.max(120, Math.round(el.getBoundingClientRect().width)))
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

/** Smallest "nice" number (1, 2, 2.5, 5 x 10^n) at or above v. */
export function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(v)))
  const f = v / exp
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10
  return nice * exp
}

export function ticks(max: number, count = 4): number[] {
  return Array.from({ length: count + 1 }, (_, i) => (max * i) / count)
}

/** Step so that at most `fit` labels are shown out of n. */
export function labelStep(n: number, fit: number): number {
  return Math.max(1, Math.ceil(n / Math.max(1, fit)))
}

export function formatNumber(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  if (Math.abs(n) >= 10_000) return `${+(n / 1000).toFixed(0)}k`
  if (Math.abs(n) >= 1000) return `${+(n / 1000).toFixed(1)}k`
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(2))
}

export interface TipState {
  x: number
  y: number
  title: string
  rows: Array<{ label: string; value: string; tone?: Tone }>
}
