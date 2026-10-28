import { useState } from 'react'
import type { PointerEvent } from 'react'
import { ChartTip, Legend } from './ChartTip'
import { formatNumber, labelShown, niceMax, seriesTone, ticks, toneVar, useElementWidth } from './chart-utils'
import type { TipState, Tone } from './chart-utils'
import './charts.css'

export interface LineSeries {
  id: string
  label: string
  values: number[]
  tone?: Tone
}

export interface LineChartProps {
  /** x labels, one per point (shared by all series) */
  labels: string[]
  series: LineSeries[]
  /** accessible name; also the SVG <title> */
  title: string
  desc?: string
  height?: number
  yFormat?: (n: number) => string
  /** fill under the first series */
  area?: boolean
}

const M = { top: 10, right: 10, bottom: 24, left: 38 }

export function LineChart({ labels, series, title, desc, height = 200, yFormat = formatNumber, area = false }: LineChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const [tip, setTip] = useState<TipState | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const n = labels.length
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)))
  const iw = width - M.left - M.right
  const ih = height - M.top - M.bottom
  const x = (i: number) => M.left + (n <= 1 ? iw / 2 : (i * iw) / (n - 1))
  const y = (v: number) => M.top + ih - (v / max) * ih
  const showLabel = labelShown(n, Math.floor(iw / 56))

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - box.left
    const i = Math.min(n - 1, Math.max(0, Math.round(((px - M.left) / iw) * (n - 1))))
    setHover(i)
    setTip({
      x: x(i),
      y: Math.max(0, y(Math.max(...series.map((s) => s.values[i] ?? 0))) - 8),
      title: labels[i],
      rows: series.map((s, k) => ({ label: s.label, value: yFormat(s.values[i] ?? 0), tone: s.tone ?? seriesTone(k) })),
    })
  }
  function leave() {
    setHover(null)
    setTip(null)
  }

  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title} onPointerMove={onMove} onPointerLeave={leave}>
        <title>{title}</title>
        {desc && <desc>{desc}</desc>}
        {ticks(max).map((t) => (
          <g key={t}>
            <line className="chart__grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
            <text className="chart__axis" x={M.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">{yFormat(t)}</text>
          </g>
        ))}
        {labels.map((l, i) =>
          showLabel(i) ? (
            <text key={i} className="chart__axis" x={x(i)} y={height - 6} textAnchor="middle">{l}</text>
          ) : null,
        )}
        {area && series[0] && n > 1 && (
          <path d={`M${x(0)},${y(0)} ${series[0].values.map((v, i) => `L${x(i)},${y(v)}`).join(' ')} L${x(n - 1)},${y(0)} Z`} fill={toneVar(series[0].tone ?? seriesTone(0))} fillOpacity={0.14} />
        )}
        {series.map((s, k) => {
          const tone = toneVar(s.tone ?? seriesTone(k))
          return (
            <g key={s.id}>
              <polyline fill="none" stroke={tone} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
              {(n <= 31 || hover !== null) && s.values.map((v, i) => (n <= 31 || i === hover ? <circle key={i} cx={x(i)} cy={y(v)} r={i === hover ? 4 : 2.5} fill={tone} /> : null))}
            </g>
          )
        })}
        {hover !== null && <line className="chart__guide" x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + ih} />}
      </svg>
      {series.length > 1 && <Legend items={series.map((s, k) => ({ label: s.label, tone: s.tone ?? seriesTone(k) }))} />}
      <ChartTip tip={tip} width={width} />
    </div>
  )
}
