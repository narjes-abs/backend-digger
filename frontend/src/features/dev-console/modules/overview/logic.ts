/** One sentence naming the area with the most errors (ties: most warnings), or undefined when all areas are clean. */
export function worstArea(rows: Array<{ area: string; errors: number; warnings: number }>): string | undefined {
  const worst = [...rows].sort((a, b) => b.errors - a.errors || b.warnings - a.warnings)[0]
  if (!worst || worst.errors + worst.warnings === 0) return undefined
  const clean = rows.filter((r) => r.errors + r.warnings === 0).map((r) => r.area)
  return `Most problems: ${worst.area} (${worst.errors} errors, ${worst.warnings} warnings).${clean.length ? ` Clean: ${clean.join(', ')}.` : ''}`
}
