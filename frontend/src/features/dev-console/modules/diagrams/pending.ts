/** Counts open items in PENDING.md: lines starting "- [ ]" above the "## Done" heading. */
export function countPending(md: string): number {
  let n = 0
  for (const line of md.split(/\r?\n/)) {
    if (/^##\s+Done\b/i.test(line)) break
    if (/^- \[ \]/.test(line)) n++
  }
  return n
}
