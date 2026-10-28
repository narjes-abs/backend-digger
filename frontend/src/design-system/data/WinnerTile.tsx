import './winner-tile.css'
import type { ReactNode } from 'react'
import { Tile } from '../layout'
import type { TileProps } from '../layout'

export interface WinnerTileProps extends Omit<TileProps, 'title' | 'children'> {
  /** ok = there is a winner; warn = none */
  tone?: 'ok' | 'warn'
  title: ReactNode
  /** trophy before the title */
  trophy?: boolean
  /** muted detail line under the title */
  meta?: ReactNode
  /** bold status line under the detail */
  note?: ReactNode
  /** `data-assist-id` of the status line */
  noteAssistId?: string
}

/** The result tile of a comparison: large title (green, or yellow with `tone="warn"`) on a plain glass tile, muted detail, one bold status line. Place it with `tileAt` in a `TileGrid`. */
export function WinnerTile({ tone = 'ok', title, trophy, meta, note, noteAssistId, className = '', ...rest }: WinnerTileProps) {
  return (
    <Tile className={`ds-winner${tone === 'warn' ? ' ds-winner--warn' : ''} ${className}`.trim()} {...rest}>
      <span className="ds-winner__title">{trophy && '🏆 '}{title}</span>
      {meta && <span className="ds-winner__meta">{meta}</span>}
      {note && <p className="ds-winner__note" data-assist-id={noteAssistId} role="status">{note}</p>}
    </Tile>
  )
}
