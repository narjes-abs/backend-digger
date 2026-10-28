/** Approximate width of one character of the stage label font (12px, semi-bold). */
const CHAR_PX = 6.6

/** Splits a stage label into at most two lines that fit `maxPx`; the second line ends with an ellipsis when it still does not fit. The full label stays in the hover card. */
export function fitLabel(label: string, maxPx: number): string[] {
  const cap = Math.max(4, Math.floor(maxPx / CHAR_PX))
  if (label.length <= cap) return [label]
  const words = label.split(/\s+/)
  let first = ''
  let i = 0
  while (i < words.length && (first ? `${first} ${words[i]}` : words[i]).length <= cap) first = first ? `${first} ${words[i++]}` : words[i++]
  if (!first) return [`${label.slice(0, cap - 1)}…`]
  const rest = words.slice(i).join(' ')
  return [first, rest.length <= cap ? rest : `${rest.slice(0, cap - 1)}…`]
}
