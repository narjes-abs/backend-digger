import './charts.css'
import { useElementWidth } from './chart-utils'

const M = { top: 12, right: 12, bottom: 26, left: 34 }
const fmt = (v: number) => v.toFixed(2)

export interface PairItem { label: string; a: number | null; b: number | null }

/** Grouped bars, run A next to run B for each metric (0-1 scale). A missing value shows "–". */
export function PairedBars({ items, nameA, nameB, title, height = 190, format = fmt }: { items: PairItem[]; nameA: string; nameB: string; title: string; height?: number; format?: (v: number) => string }) {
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
      <rect className={cls} x={cx} y={y(v)} width={bw} height={Math.max(1, M.top + ih - y(v))} rx={2}><title>{`${who} - ${label}: ${format(v)}`}</title></rect>
      <text className="chart__value" x={cx + bw / 2} y={y(v) - 3} textAnchor="middle">{format(v)}</text>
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
              {bar(it.a, c - bw - 1, 'chart__bar-a', nameA, it.label)}
              {bar(it.b, c + 1, 'chart__bar-b', nameB, it.label)}
              <text className="chart__axis" x={c} y={height - 8} textAnchor="middle">{it.label.length > 16 ? `${it.label.slice(0, 15)}…` : it.label}</text>
            </g>
          )
        })}
      </svg>
      <ul className="chart__legend">
        <li><span className="chart__swatch chart__sw-a" />A: {nameA}</li>
        <li><span className="chart__swatch chart__sw-b" />B: {nameB}</li>
      </ul>
    </div>
  )
}
