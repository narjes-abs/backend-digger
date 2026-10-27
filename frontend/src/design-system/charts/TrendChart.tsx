import './charts.css'
import { useElementWidth } from './chart-utils'

export interface TrendPoint { run_id: string; label: string; value: number | null }

const M = { top: 12, right: 12, bottom: 26, left: 34 }
const fmt = (v: number) => v.toFixed(2)

/** One metric over runs on a 0-1 scale: dashed target line, gaps where the metric was not measured, best run ringed. */
export function TrendChart({ points, target, best, title, height = 170, format = fmt }: { points: TrendPoint[]; target: number; best: number; title: string; height?: number; format?: (v: number) => string }) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const n = points.length
  const iw = width - M.left - M.right
  const ih = height - M.top - M.bottom
  const x = (i: number) => M.left + (n <= 1 ? iw / 2 : (i * iw) / (n - 1))
  const y = (v: number) => M.top + ih - Math.min(1, Math.max(0, v)) * ih
  const segments: string[] = []
  let cur: string[] = []
  points.forEach((p, i) => {
    if (p.value === null) { if (cur.length) segments.push(cur.join(' ')); cur = [] } else cur.push(`${x(i)},${y(p.value)}`)
  })
  if (cur.length) segments.push(cur.join(' '))
  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 70))))
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        <title>{title}</title>
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line className="chart__grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
            <text className="chart__axis" x={M.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">{t.toFixed(1)}</text>
          </g>
        ))}
        <line className="chart__target" x1={M.left} x2={width - M.right} y1={y(target)} y2={y(target)} />
        <text className="chart__target-label" x={M.left + 4} y={y(target) - 4} textAnchor="start">target {target.toFixed(2)}</text>
        {points.map((p, i) => (i % step === 0 || i === n - 1) && (
          <text key={p.run_id} className="chart__axis" x={x(i)} y={height - 8} textAnchor={n > 1 && i === n - 1 ? 'end' : n > 1 && i === 0 ? 'start' : 'middle'}>{p.label.length > 12 ? `${p.label.slice(0, 11)}…` : p.label}</text>
        ))}
        {segments.map((s, k) => <polyline key={k} className="chart-trend__line" fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s} />)}
        {points.map((p, i) => p.value === null ? null : (
          <g key={p.run_id}>
            {i === best && <circle className="chart__best-ring" cx={x(i)} cy={y(p.value)} r={8} fill="none" strokeWidth={2} />}
            <circle className="chart-trend__dot" cx={x(i)} cy={y(p.value)} r={3.5}><title>{`${p.label}: ${format(p.value)}${i === best ? ' (best)' : ''}`}</title></circle>
            {i === best && <text className="chart__value" x={x(i)} y={y(p.value) - 12} textAnchor={n > 1 && i === n - 1 ? 'end' : 'middle'}>best {format(p.value)}</text>}
          </g>
        ))}
      </svg>
    </div>
  )
}
