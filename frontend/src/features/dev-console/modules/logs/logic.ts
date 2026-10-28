export const RAW_PAGE = 2000

/** First line of a window of `size` lines that contains `target` with some context above it. */
export function rawWindowStart(target: number, total: number, size = RAW_PAGE, before = 300): number {
  const start = Math.max(1, target - before)
  return Math.max(1, Math.min(start, total - size + 1))
}

/** First line of the last `size` lines. */
export function tailStart(total: number, size = RAW_PAGE): number {
  return Math.max(1, total - size + 1)
}
