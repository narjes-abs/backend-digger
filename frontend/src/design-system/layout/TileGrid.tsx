import './layout.css'
import type { CSSProperties, ReactNode } from 'react'

export interface TileGridProps {
  /** pairs: two tiles per row from 880px; spans: every child full width unless it sets tileAt() */
  mode?: 'pairs' | 'spans'
  /** three balanced CSS columns from 1100px (long step lists); only with mode "pairs" */
  balanced?: boolean
  children: ReactNode
  className?: string
}

/** Puzzle grid: tiles of different sizes that fit together. Put Tile (or a section holding a .dc-card) inside. */
export function TileGrid({ mode = 'pairs', balanced = false, children, className = '' }: TileGridProps) {
  const cls = `ds-grid ds-grid--${mode}${balanced && mode === 'pairs' ? ' ds-grid--balanced' : ''} ${className}`.trim()
  return <div className="ds-grid-host"><div className={cls}>{children}</div></div>
}

/** Style for a child of a mode="spans" grid: columns start..start+span-1 of 12, optionally spanning `rows` rows (wide layout only). */
export function tileAt(start: number, span: number, rows?: number): CSSProperties {
  return { '--tile-col': `${start} / span ${span}`, ...(rows ? { '--tile-row': `span ${rows}` } : {}) } as CSSProperties
}
