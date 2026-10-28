import { useState } from 'react'
import { ChartTip } from './ChartTip'
import { toneVar, useElementWidth } from './chart-utils'
import { fitLabel } from './stage-label'
import type { TipState, Tone } from './chart-utils'
import './charts.css'

export interface StageItem {
  id: string
  label: string
  status: 'done' | 'running' | 'waiting' | 'failed'
  /** short second line, e.g. "14 of 14 files" */
  detail?: string
}

export interface StageStripProps {
  stages: StageItem[]
  title: string
  desc?: string
}

const STATUS_TONE: Record<StageItem['status'], Tone> = { done: 'ok', running: 1, waiting: 'muted', failed: 'bad' }
const STATUS_WORD: Record<StageItem['status'], string> = { done: 'Done', running: 'Running', waiting: 'Waiting', failed: 'Failed' }

/** Pipeline stages as a row of arrows (two or three rows on narrow screens). */
export function StageStrip({ stages, title, desc }: StageStripProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const [tip, setTip] = useState<TipState | null>(null)
  const perRow = width < 460 ? 2 : width < 720 ? 3 : stages.length
  const rows = Math.ceil(stages.length / perRow)
  const rowH = 54
  const gap = 4
  const w = (width - gap * (perRow - 1)) / perRow
  const tip_ = 10
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={rows * rowH + (rows - 1) * gap} viewBox={`0 0 ${width} ${rows * rowH + (rows - 1) * gap}`} role="img" aria-label={title}>
        <title>{title}</title>
        {desc && <desc>{desc}</desc>}
        {stages.map((s, i) => {
          const col = i % perRow
          const row = Math.floor(i / perRow)
          const x0 = col * (w + gap)
          const y0 = row * (rowH + gap)
          const tone = toneVar(STATUS_TONE[s.status])
          const last = col === perRow - 1 || i === stages.length - 1
          const pts = `${x0},${y0} ${x0 + w - (last ? 0 : tip_)},${y0} ${x0 + w},${y0 + rowH / 2} ${x0 + w - (last ? 0 : tip_)},${y0 + rowH} ${x0},${y0 + rowH}`
          const cx = x0 + (w - (last ? 0 : tip_)) / 2
          const lines = fitLabel(s.label, w - tip_ - 10)
          const detail = w >= 96 ? s.detail : undefined
          const base = detail ? (lines.length > 1 ? 17 : 22) : lines.length > 1 ? 25 : 31
          return (
            <g key={s.id} onPointerEnter={() => setTip({ x: cx, y: y0 - 2, title: s.label, rows: [{ label: STATUS_WORD[s.status], value: s.detail ?? '', tone: STATUS_TONE[s.status] }] })} onPointerLeave={() => setTip(null)}>
              <polygon points={last ? `${x0},${y0} ${x0 + w},${y0} ${x0 + w},${y0 + rowH} ${x0},${y0 + rowH}` : pts} fill={tone} fillOpacity={s.status === 'waiting' ? 0.12 : 0.2} stroke={tone} strokeWidth={1.2} />
              <text className="chart__stage-label" x={cx} textAnchor="middle">
                {lines.map((l, k) => <tspan key={k} x={cx} y={y0 + base + k * 13}>{l}</tspan>)}
              </text>
              {detail && <text className="chart__axis" x={cx} y={y0 + (lines.length > 1 ? 47 : 39)} textAnchor="middle">{detail.length > w / 6.2 ? `${detail.slice(0, Math.floor(w / 6.2) - 1)}…` : detail}</text>}
            </g>
          )
        })}
      </svg>
      <ChartTip tip={tip} width={width} />
    </div>
  )
}
