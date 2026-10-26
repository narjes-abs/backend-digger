import type { CheckStatus } from '../../../api/analytics-types'

const CHECK: Record<CheckStatus, { label: string; cls: string }> = {
  pass: { label: 'Passed', cls: 'dc-tag dc-tag--ok' },
  retried: { label: 'Retried', cls: 'dc-tag dc-tag--warn' },
  partial: { label: 'Partial', cls: 'dc-tag dc-tag--bad' },
  skipped: { label: 'Skipped', cls: 'dc-tag' },
}

export function checkLabel(status: CheckStatus): string {
  return CHECK[status]?.label ?? status
}

/** Status of the answer check: pass, retried, partial or skipped. */
export function CheckChip({ status }: { status: CheckStatus }) {
  const c = CHECK[status] ?? { label: status, cls: 'dc-tag' }
  return <span className={c.cls} title="Answer check">{c.label}</span>
}
