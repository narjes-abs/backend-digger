/** Sentence chunking for streamed speech: plain text for a speech engine and complete sentences out of a streaming buffer. */

const ABBREV = /(?:\b(?:e\.g|i\.e|vs|fig|dr|mr|mrs|ms))\.$/i

/** Plain text for a speech engine: no markdown marks, code blocks replaced by a short phrase, links read by their label. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' (code omitted). ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Takes the complete sentences out of a streaming buffer. A sentence ends at . ! ? followed by whitespace (so 0.83 and
 * file names stay whole) or at a line break; chunks shorter than `minLen` wait for the next sentence; an open code fence
 * is held back. `final` flushes whatever is left.
 */
export function takeSentences(buffer: string, final = false, minLen = 24): { sentences: string[]; rest: string } {
  let limit = buffer.length
  const fences = buffer.match(/```/g)?.length ?? 0
  if (fences % 2 === 1 && !final) limit = buffer.lastIndexOf('```')
  const head = buffer.slice(0, limit)
  const sentences: string[] = []
  let start = 0
  let i = 0
  while (i < head.length) {
    const c = head[i]
    const next = head[i + 1]
    const end = (c === '\n') || ((c === '.' || c === '!' || c === '?') && next !== undefined && /\s/.test(next) && !ABBREV.test(head.slice(Math.max(0, i - 8), i + 1)))
    if (end) {
      const chunk = head.slice(start, i + 1)
      if (speakable(chunk).length >= minLen) { sentences.push(chunk); start = i + 1 }
    }
    i++
  }
  let rest = buffer.slice(start)
  if (final && rest.trim()) { sentences.push(rest); rest = '' }
  return { sentences: sentences.map(speakable).filter(Boolean), rest }
}
