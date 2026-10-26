import { useElementWidth } from '../../../../components/charts/chart-utils'
import '../../../../components/charts/charts.css'
import { formatMetric } from './eval-logic'
import type { TrendPoint } from './eval-logic'

const M = { top: 12, right: 12, bottom: 26, left: 34 }

/** One metric over runs on a 0-1 scale: dashed target line, gaps where the metric was not measured, best run ringed. */
export function TrendChart({ points, target, best, title, height = 170 }: { points: TrendPoint[]; target: number; best: number; title: string; height?: number }) {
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
        <line className="eval-target" x1={M.left} x2={width - M.right} y1={y(target)} y2={y(target)} />
        <text className="eval-target-label" x={M.left + 4} y={y(target) - 4} textAnchor="start">target {target.toFixed(2)}</text>
        {points.map((p, i) => (i % step === 0 || i === n - 1) && (
          <text key={p.run_id} className="chart__axis" x={x(i)} y={height - 8} textAnchor={n > 1 && i === n - 1 ? 'end' : n > 1 && i === 0 ? 'start' : 'middle'}>{p.label.length > 12 ? `${p.label.slice(0, 11)}…` : p.label}</text>
        ))}
        {segments.map((s, k) => <polyline key={k} className="eval-line" fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s} />)}
        {points.map((p, i) => p.value === null ? null : (
          <g key={p.run_id}>
            {i === best && <circle className="eval-best-ring" cx={x(i)} cy={y(p.value)} r={8} fill="none" strokeWidth={2} />}
            <circle className="eval-dot" cx={x(i)} cy={y(p.value)} r={3.5}><title>{`${p.label}: ${formatMetric(p.value)}${i === best ? ' (best)' : ''}`}</title></circle>
            {i === best && <text className="chart__value" x={x(i)} y={y(p.value) - 12} textAnchor={n > 1 && i === n - 1 ? 'end' : 'middle'}>best {formatMetric(p.value)}</text>}
          </g>
        ))}
      </svg>
    </div>
  )
}

export interface PairItem { label: string; a: number | null; b: number | null }

/** Grouped bars, run A next to run B for each metric (0-1 scale). A missing value shows "–". */
export function PairedBars({ items, nameA, nameB, title, height = 190 }: { items: PairItem[]; nameA: string; nameB: string; title: string; height?: number }) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const iw = width - M.left - M.right
  const ih = height - M.top - M.bottom
  const slot = iw / Math.max(1, items.length)
  const bw = Math.max(6, Math.min(28, slot * 0.34))
  const y = (v: number) => M.top + ih - Math.min(1, Math.max(0, v)) * ih
  const bar = (v: number | null, cx: number, cls: string, who: string, label: string) => v === null ? (
    <text className="chart__axis" x={cx + bw / 2} y={M.top + ih - 4} textAnchor="middle">–</text>
  ) : (
    <g>
      <rect className={cls} x={cx} y={y(v)} width={bw} height={Math.max(1, M.top + ih - y(v))} rx={2}><title>{`${who} - ${label}: ${formatMetric(v)}`}</title></rect>
      <text className="chart__value" x={cx + bw / 2} y={y(v) - 3} textAnchor="middle">{formatMetric(v)}</text>
    </g>
  )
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
        {items.map((it, i) => {
          const c = M.left + slot * i + slot / 2
          return (
            <g key={it.label}>
              {bar(it.a, c - bw - 1, 'eval-bar-a', nameA, it.label)}
              {bar(it.b, c + 1, 'eval-bar-b', nameB, it.label)}
              <text className="chart__axis" x={c} y={height - 8} textAnchor="middle">{it.label.length > 16 ? `${it.label.slice(0, 15)}…` : it.label}</text>
            </g>
          )
        })}
      </svg>
      <ul className="chart__legend">
        <li><span className="chart__swatch eval-sw-a" />A: {nameA}</li>
        <li><span className="chart__swatch eval-sw-b" />B: {nameB}</li>
      </ul>
    </div>
  )
}

export interface ManySeries { id: string; name: string; model: string; winner: boolean; detail?: string }
export interface ManyGroup { key: string; label: string; values: Array<number | null> }

/** Grouped bars: x = metrics (Overall first), one colour per run, the winner's bars emphasised. Values 0-1 shown as %. */
export function GroupedBars({ groups, series, title, hasWinner = false, height = 240 }: { groups: ManyGroup[]; series: ManySeries[]; title: string; hasWinner?: boolean; height?: number }) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const iw = width - M.left - M.right
  const ih = height - M.top - M.bottom
  const minBw = 4
  const slot = Math.max(iw / Math.max(1, groups.length), series.length * minBw + 12)
  const bw = Math.max(minBw, Math.min(24, (slot * 0.8) / Math.max(1, series.length)))
  const svgW = Math.max(width, M.left + M.right + slot * groups.length)
  const y = (v: number) => M.top + ih - Math.min(1, Math.max(0, v)) * ih
  const pctText = (v: number) => `${Math.round(v * 100)}%`
  return (
    <div className="chart" ref={ref}>
      <div style={{ overflowX: 'auto' }}>
      <svg width={svgW} height={height} viewBox={`0 0 ${svgW} ${height}`} role="img" aria-label={title}>
        <title>{title}</title>
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line className="chart__grid" x1={M.left} x2={svgW - M.right} y1={y(t)} y2={y(t)} />
            <text className="chart__axis" x={M.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">{Math.round(t * 100)}%</text>
          </g>
        ))}
        {groups.map((g, gi) => {
          const c = M.left + slot * gi + slot / 2
          const x0 = c - (bw * series.length) / 2
          return (
            <g key={g.key}>
              {g.values.map((v, i) => v === null ? null : (
                <rect key={series[i].id} className={`eval-gbar eval-gbar--${(i % 6) + 1}${i >= 6 ? ' eval-gbar--alt' : ''}${hasWinner ? (series[i].winner ? ' eval-gbar--win' : ' eval-gbar--dim') : ''}`} x={x0 + i * bw} y={y(v)} width={Math.max(2, bw - 1)} height={Math.max(1, M.top + ih - y(v))} rx={2}>
                  <title>{`${series[i].name} (${series[i].model}) - ${g.label}: ${pctText(v)}${series[i].winner ? ' (winner)' : ''}`}</title>
                </rect>
              ))}
              <text className="chart__axis" x={c} y={height - 8} textAnchor="middle">{g.label.length > 14 ? `${g.label.slice(0, 13)}…` : g.label}</text>
            </g>
          )
        })}
      </svg>
      </div>
      <ul className="chart__legend">
        {series.map((s, i) => <li key={s.id} title={s.detail} tabIndex={s.detail ? 0 : undefined} aria-label={s.detail}><span className={`chart__swatch eval-sw--${(i % 6) + 1}${i >= 6 ? ' eval-sw--alt' : ''}`} />{s.winner ? '🏆 ' : ''}{s.name} ({s.model})</li>)}
      </ul>
    </div>
  )
}
