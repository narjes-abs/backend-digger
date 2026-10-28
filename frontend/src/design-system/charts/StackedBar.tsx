import { useState } from 'react'
import { ChartTip, Legend } from './ChartTip'
import { formatNumber, labelShown, niceMax, seriesTone, ticks, toneVar, useElementWidth } from './chart-utils'
import type { TipState, Tone } from './chart-utils'
import './charts.css'

export interface StackSeries {
  id: string
  label: string
  /** one value per label */
  values: number[]
  tone?: Tone
}

export interface StackedBarProps {
  labels: string[]
  /** stacked bottom to top (left to right when horizontal), in this order */
  series: StackSeries[]
  title: string
  desc?: string
  orientation?: 'vertical' | 'horizontal'
  height?: number
  valueFormat?: (n: number) => string
}

export function StackedBar({ labels, series, title, desc, orientation = 'vertical', height = 200, valueFormat = formatNumber }: StackedBarProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const [tip, setTip] = useState<TipState | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0))
  const max = niceMax(Math.max(0, ...totals))
  const tones = series.map((s, k) => s.tone ?? seriesTone(k))
  const horizontal = orientation === 'horizontal'
  const rowH = 28
  const h = horizontal ? labels.length * rowH + 8 : height

  const show = (i: number, x: number, y: number) => {
    setHover(i)
    setTip({
      x, y, title: labels[i],
      rows: [...series.map((s, k) => ({ label: s.label, value: valueFormat(s.values[i] ?? 0), tone: tones[k] })), { label: 'Total', value: valueFormat(totals[i]) }],
    })
  }
  const hide = () => {
    setHover(null)
    setTip(null)
  }
  const legend = <Legend items={series.map((s, k) => ({ label: s.label, tone: tones[k] }))} />

  if (horizontal) {
    const left = Math.min(130, Math.max(64, width * 0.3))
    const iw = width - left - 40
    return (
      <div className="chart" ref={ref}>
        <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={title}>
          <title>{title}</title>
          {desc && <desc>{desc}</desc>}
          {labels.map((l, i) => {
            const y = 4 + i * rowH
            let acc = 0
            return (
              <g key={l} onPointerEnter={() => show(i, left + (totals[i] / max) * iw, y - 2)} onPointerLeave={hide} opacity={hover === null || hover === i ? 1 : 0.6}>
                <text className="chart__axis" x={left - 8} y={y + rowH / 2 - 2} textAnchor="end" dominantBaseline="middle">{l}</text>
                {series.map((s, k) => {
                  const w = ((s.values[i] ?? 0) / max) * iw
                  const rect = w > 0 ? <rect key={s.id} x={left + acc} y={y + 4} width={w} height={rowH - 12} fill={toneVar(tones[k])} /> : null
                  acc += w
                  return rect
                })}
                <text className="chart__value" x={left + acc + 6} y={y + rowH / 2 - 2} dominantBaseline="middle">{valueFormat(totals[i])}</text>
              </g>
            )
          })}
        </svg>
        {legend}
        <ChartTip tip={tip} width={width} />
      </div>
    )
  }

  const M = { top: 10, right: 8, bottom: 24, left: 38 }
  const iw = width - M.left - M.right
  const ih = h - M.top - M.bottom
  const slot = iw / Math.max(1, labels.length)
  const bw = Math.max(3, Math.min(32, slot * 0.7))
  const showLabel = labelShown(labels.length, Math.floor(iw / 44))
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={title}>
        <title>{title}</title>
        {desc && <desc>{desc}</desc>}
        {ticks(max).map((t) => {
          const y = M.top + ih - (t / max) * ih
          return (
            <g key={t}>
              <line className="chart__grid" x1={M.left} x2={width - M.right} y1={y} y2={y} />
              <text className="chart__axis" x={M.left - 6} y={y} textAnchor="end" dominantBaseline="middle">{valueFormat(t)}</text>
            </g>
          )
        })}
        {labels.map((l, i) => {
          const cx = M.left + slot * i + slot / 2
          let acc = 0
          return (
            <g key={l + i} onPointerEnter={() => show(i, cx, M.top + ih - (totals[i] / max) * ih - 6)} onPointerLeave={hide} opacity={hover === null || hover === i ? 1 : 0.6}>
              <rect x={M.left + slot * i} y={M.top} width={slot} height={ih} fill="none" pointerEvents="all" />
              {series.map((s, k) => {
                const sh = ((s.values[i] ?? 0) / max) * ih
                const rect = sh > 0 ? <rect key={s.id} x={cx - bw / 2} y={M.top + ih - acc - sh} width={bw} height={sh} fill={toneVar(tones[k])} /> : null
                acc += sh
                return rect
              })}
              {showLabel(i) && <text className="chart__axis" x={cx} y={h - 6} textAnchor="middle">{l}</text>}
            </g>
          )
        })}
      </svg>
      {legend}
      <ChartTip tip={tip} width={width} />
    </div>
  )
}
