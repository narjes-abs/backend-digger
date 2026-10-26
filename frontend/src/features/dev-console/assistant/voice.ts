/** Browser voice for the assistant: Web Speech API only (no keys, no packages). Recognition and synthesis are separate. */
import { takeSentences } from './assistant-logic'

interface RecAlt { transcript: string }
interface RecResult { isFinal: boolean; 0: RecAlt; length: number }
interface RecEvent { resultIndex: number; results: ArrayLike<RecResult> }
export interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: RecEvent) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  onspeechstart: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type RecognitionCtor = new () => Recognition

export function recognitionCtor(): RecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}
export const synthesisSupported = (): boolean => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

/** The text heard so far in one recognition session: finished parts plus the interim tail. */
export function transcriptOf(e: RecEvent): { text: string; final: boolean } {
  let text = ''
  let final = true
  for (let i = 0; i < e.results.length; i++) {
    text += e.results[i][0].transcript
    if (!e.results[i].isFinal) final = false
  }
  return { text: text.trim(), final }
}

/**
 * Speaks a streaming answer sentence by sentence: `update(fullTextSoFar)` after every token, `end()` when the answer is
 * complete. Each finished sentence is queued at once, so speech starts while the rest is still being written.
 */
export class StreamSpeaker {
  private consumed = 0
  private buffer = ''
  private pending = 0
  private ended = true
  private gen = 0
  private onState: (speaking: boolean) => void
  private lang?: string
  constructor(onState: (speaking: boolean) => void, lang?: string) {
    this.onState = onState
    this.lang = lang
  }

  begin() {
    this.cancel()
    this.ended = false
    this.consumed = 0
    this.buffer = ''
  }
  update(fullText: string) {
    if (this.ended) return
    this.buffer += fullText.slice(this.consumed)
    this.consumed = fullText.length
    const { sentences, rest } = takeSentences(this.buffer)
    this.buffer = rest
    sentences.forEach((s) => this.say(s))
  }
  end() {
    if (this.ended) return
    const { sentences } = takeSentences(this.buffer, true)
    this.buffer = ''
    this.ended = true
    sentences.forEach((s) => this.say(s))
  }
  cancel() {
    this.gen++
    this.ended = true
    this.buffer = ''
    this.pending = 0
    if (synthesisSupported()) window.speechSynthesis.cancel()
    this.onState(false)
  }
  private say(text: string) {
    if (!synthesisSupported()) return
    const u = new SpeechSynthesisUtterance(text)
    if (this.lang) u.lang = this.lang
    const gen = this.gen
    this.pending++
    this.onState(true)
    const done = () => {
      if (gen !== this.gen) return
      this.pending = Math.max(0, this.pending - 1)
      if (this.pending === 0 && this.ended) this.onState(false)
    }
    u.onend = done
    u.onerror = done
    window.speechSynthesis.speak(u)
  }
}
