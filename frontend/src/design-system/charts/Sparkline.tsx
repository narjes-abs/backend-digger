import { toneVar, useElementWidth } from './chart-utils'
import type { Tone } from './chart-utils'
import './charts.css'

export interface SparklineProps {
  values: number[]
  /** accessible name, e.g. "Answers with a source, last 14 days" */
  ariaLabel: string
  tone?: Tone
  height?: number
}

export function Sparkline({ values, ariaLabel, tone = 1, height = 28 }: SparklineProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>(120)
  const pad = 3
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const x = (i: number) => pad + (values.length <= 1 ? 0 : (i * (width - 2 * pad)) / (values.length - 1))
  const y = (v: number) => pad + (height - 2 * pad) - ((v - min) / span) * (height - 2 * pad)
  const last = values.length - 1
  return (
    <div className="chart chart--spark" ref={ref}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
        <title>{ariaLabel}</title>
        {values.length > 0 && (
          <>
            <polyline fill="none" stroke={toneVar(tone)} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" points={values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            <circle cx={x(last)} cy={y(values[last])} r={2.5} fill={toneVar(tone)} />
          </>
        )}
      </svg>
    </div>
  )
}
