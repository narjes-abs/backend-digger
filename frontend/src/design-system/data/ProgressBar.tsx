import './progress-bar.css'

export interface ProgressBarProps {
  value: number
  /** total; 0 (or less) means the total is not known yet and the bar is indeterminate */
  max: number
  /** accessible name and the text above the bar */
  label: string
  /** one muted line under the bar, e.g. the current step */
  detail?: string
}

/** Horizontal progress bar with a label and an optional detail line. */
export function ProgressBar({ value, max, label, detail }: ProgressBarProps) {
  const known = max > 0
  const now = known ? Math.min(Math.max(value, 0), max) : 0
  return (
    <div className="ds-progress">
      <div className="ds-progress__label">{label}</div>
      <div className={`ds-progress__track${known ? '' : ' ds-progress__track--indeterminate'}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={known ? max : undefined} aria-valuenow={known ? now : undefined}>
        <div className="ds-progress__fill" style={known ? { width: `${(now / max) * 100}%` } : undefined} />
      </div>
      {detail && <div className="ds-progress__detail">{detail}</div>}
    </div>
  )
}
