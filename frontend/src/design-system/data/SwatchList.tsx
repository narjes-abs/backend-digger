import './swatch-list.css'
import type { ReactNode } from 'react'
import { toneVar } from '../charts/chart-utils'
import type { Tone } from '../charts/chart-utils'

export interface SwatchItem {
  id: string
  label: string
  /** colour of the swatch (chart token number, status name or 'muted') */
  tone: Tone
  /** any CSS colour (e.g. `seriesColor(i)` or a token); overrides `tone` */
  color?: string
  /** `dot` (default), hollow `ring`, or `none` for a plain chip */
  swatch?: 'dot' | 'ring' | 'none'
  /** one short status, e.g. a StatusTag */
  tag?: ReactNode
  /** one short number, e.g. "42 chunks" */
  meta?: ReactNode
  /** small icon button beside the chip, e.g. remove; it never toggles the chip. `label` is its accessible name; `disabled` (the reason, shown as its title) switches it off */
  action?: { label: string; onClick: () => void; disabled?: string }
}

export interface SwatchListProps {
  label: string
  items: SwatchItem[]
  selected: ReadonlySet<string>
  onToggle: (id: string) => void
  /** called with the hovered / focused id, or null when the pointer leaves */
  onHover?: (id: string | null) => void
  /** wrapped row of chips instead of a column */
  inline?: boolean
  className?: string
}

/** Selectable list whose swatches double as the colour key of a chart (many can be on at once). */
export function SwatchList({ label, items, selected, onToggle, onHover, inline = false, className = '' }: SwatchListProps) {
  return (
    <ul className={`ds-swatchlist${inline ? ' ds-swatchlist--inline' : ''} ${className}`.trim()} aria-label={label} onPointerLeave={() => onHover?.(null)}>
      {items.map((it) => (
        <li key={it.id} className="ds-swatchlist__row">
          <button type="button" className={`ds-swatchlist__item${it.action ? ' ds-swatchlist__item--action' : ''}`} aria-pressed={selected.has(it.id)} onClick={() => onToggle(it.id)}
            onPointerEnter={() => onHover?.(it.id)} onFocus={() => onHover?.(it.id)} onBlur={() => onHover?.(null)}>
            {it.swatch !== 'none' && <SwatchDot colour={it.color ?? toneVar(it.tone)} ring={it.swatch === 'ring'} />}
            <span className="ds-swatchlist__label">{it.label}</span>
            {it.tag}
            {it.meta !== undefined && <span className="ds-swatchlist__meta">{it.meta}</span>}
          </button>
          {it.action && (
            <button type="button" className="ds-swatchlist__action" aria-label={it.action.label} title={it.action.disabled ?? it.action.label} disabled={it.action.disabled !== undefined} onClick={it.action.onClick}>
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3 4h10M6.5 4V2.5h3V4M4.5 4l.5 9h6l.5-9M7 6.5v4M9 6.5v4" /></svg>
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function SwatchDot({ colour, ring }: { colour: string; ring: boolean }) {
  return <span className={`ds-swatchlist__swatch${ring ? ' ds-swatchlist__swatch--ring' : ''}`} style={ring ? { borderColor: colour } : { background: colour }} aria-hidden="true" />
}
