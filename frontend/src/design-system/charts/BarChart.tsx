import { useState } from 'react'
import { ChartTip } from './ChartTip'
import { formatNumber, labelShown, niceMax, ticks, toneVar, useElementWidth } from './chart-utils'
import type { TipState, Tone } from './chart-utils'
import './charts.css'

export interface BarDatum {
  label: string
  value: number
  tone?: Tone
}

export interface BarChartProps {
  data: BarDatum[]
  title: string
  desc?: string
  orientation?: 'vertical' | 'horizontal'
  /** vertical: chart height; horizontal: height is derived from the row count */
  height?: number
  valueFormat?: (n: number) => string
  /** default tone for bars without their own */
  tone?: Tone
}

export function BarChart({ data, title, desc, orientation = 'vertical', height = 200, valueFormat = formatNumber, tone = 1 }: BarChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const [tip, setTip] = useState<TipState | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)))
  const horizontal = orientation === 'horizontal'
  const rowH = 26
  const h = horizontal ? data.length * rowH + 8 : height

  const show = (i: number, x: number, y: number) => {
    setHover(i)
    setTip({ x, y, title: data[i].label, rows: [{ label: 'Value', value: valueFormat(data[i].value), tone: data[i].tone ?? tone }] })
  }
  const hide = () => {
    setHover(null)
    setTip(null)
  }

  if (horizontal) {
    const left = Math.min(150, Math.max(70, width * 0.36))
    const iw = width - left - 44
    return (
      <div className="chart" ref={ref}>
        <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={title}>
          <title>{title}</title>
          {desc && <desc>{desc}</desc>}
          {data.map((d, i) => {
            const y = 4 + i * rowH
            const w = (d.value / max) * iw
            return (
              <g key={d.label} onPointerEnter={() => show(i, left + w, y - 2)} onPointerLeave={hide}>
                <text className="chart__axis" x={left - 8} y={y + rowH / 2 - 2} textAnchor="end" dominantBaseline="middle">{d.label.length > 22 ? `${d.label.slice(0, 21)}…` : d.label}</text>
                <rect x={left} y={y + 3} width={Math.max(2, w)} height={rowH - 10} rx={3} fill={toneVar(d.tone ?? tone)} opacity={hover === null || hover === i ? 1 : 0.55} />
                <text className="chart__value" x={left + Math.max(2, w) + 6} y={y + rowH / 2 - 2} dominantBaseline="middle">{valueFormat(d.value)}</text>
              </g>
            )
          })}
        </svg>
        <ChartTip tip={tip} width={width} />
      </div>
    )
  }

  const M = { top: 10, right: 8, bottom: 24, left: 38 }
  const iw = width - M.left - M.right
  const ih = h - M.top - M.bottom
  const slot = iw / Math.max(1, data.length)
  const bw = Math.max(3, Math.min(40, slot * 0.64))
  const showLabel = labelShown(data.length, Math.floor(iw / 52))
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
        {data.map((d, i) => {
          const bh = (d.value / max) * ih
          const cx = M.left + slot * i + slot / 2
          return (
            <g key={d.label + i} onPointerEnter={() => show(i, cx, M.top + ih - bh - 6)} onPointerLeave={hide}>
              <rect x={M.left + slot * i} y={M.top} width={slot} height={ih} fill="none" pointerEvents="all" />
              <rect x={cx - bw / 2} y={M.top + ih - bh} width={bw} height={Math.max(bh, d.value > 0 ? 1 : 0)} rx={2} fill={toneVar(d.tone ?? tone)} opacity={hover === null || hover === i ? 1 : 0.55} />
              {showLabel(i) && <text className="chart__axis" x={cx} y={h - 6} textAnchor="middle">{d.label}</text>}
            </g>
          )
        })}
      </svg>
      <ChartTip tip={tip} width={width} />
    </div>
  )
}
