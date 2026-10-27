import { useState } from 'react'
import { ChartTip, Legend } from './ChartTip'
import { formatNumber, toneVar } from './chart-utils'
import type { TipState, Tone } from './chart-utils'
import './charts.css'

export interface RingSegment {
  label: string
  value: number
  tone: Tone
}

export interface RingProps {
  segments: RingSegment[]
  title: string
  desc?: string
  /** big text in the middle, e.g. "91%" */
  centerValue?: string
  /** small text under it */
  centerLabel?: string
  /** max diameter in px (it shrinks to fit its parent) */
  size?: number
  valueFormat?: (n: number) => string
}

export function Ring({ segments, title, desc, centerValue, centerLabel, size = 168, valueFormat = formatNumber }: RingProps) {
  const [tip, setTip] = useState<TipState | null>(null)
  const total = segments.reduce((a, s) => a + s.value, 0)
  const r = 44
  const c = 2 * Math.PI * r
  let offset = 0
  return (
    <div className="chart chart--ring">
      <div className="chart__ring-box" style={{ maxWidth: size }}>
        <svg viewBox="0 0 120 120" role="img" aria-label={title} width="100%">
          <title>{title}</title>
          {desc && <desc>{desc}</desc>}
          <circle className="chart__track" cx="60" cy="60" r={r} fill="none" strokeWidth="14" />
          {total > 0 &&
            segments.map((s) => {
              const len = (s.value / total) * c
              const el = (
                <circle
                  key={s.label}
                  cx="60" cy="60" r={r} fill="none" strokeWidth="14" stroke={toneVar(s.tone)}
                  strokeDasharray={`${Math.max(0, len - (segments.length > 1 ? 1.5 : 0))} ${c}`}
                  strokeDashoffset={-offset}
                  transform="rotate(-90 60 60)"
                  onPointerEnter={() => setTip({ x: 60 * (size / 120), y: 8, title: s.label, rows: [{ label: 'Value', value: `${valueFormat(s.value)} (${Math.round((s.value / total) * 100)}%)`, tone: s.tone }] })}
                  onPointerLeave={() => setTip(null)}
                />
              )
              offset += len
              return el
            })}
          {centerValue && <text className="chart__center-value" x="60" y={centerLabel ? 58 : 64} textAnchor="middle" dominantBaseline="middle">{centerValue}</text>}
          {centerLabel && <text className="chart__axis" x="60" y="74" textAnchor="middle">{centerLabel}</text>}
        </svg>
        <ChartTip tip={tip} width={size} />
      </div>
      <Legend items={segments.map((s) => ({ label: `${s.label} (${valueFormat(s.value)})`, tone: s.tone }))} />
    </div>
  )
}
