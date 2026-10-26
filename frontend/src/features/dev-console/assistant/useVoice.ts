import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { recognitionCtor, StreamSpeaker, synthesisSupported, transcriptOf } from './voice'
import type { Recognition } from './voice'

export const VOICE_PRIVACY = 'Chrome sends speech to Google for recognition'
export const VOICE_MISSING = 'Voice input is not available in this browser (the Web Speech API is missing, e.g. in Firefox). Typing works as usual.'

interface Options {
  /** live words while talking (shown in the input) */
  onInterim: (text: string) => void
  /** end of speech: the finished sentence */
  onFinal: (text: string) => void
  /** the user started talking while the assistant was speaking or writing */
  onBargeIn: () => void
}

export interface Voice {
  canListen: boolean
  canSpeak: boolean
  listening: boolean
  speaking: boolean
  talk: boolean
  error: string
  toggleMic: () => void
  toggleTalk: () => void
  stopSpeaking: () => void
  speaker: StreamSpeaker
}

export function useVoice(opts: Options): Voice {
  const Ctor = useMemo(() => recognitionCtor(), [])
  const canSpeak = useMemo(() => synthesisSupported(), [])
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [talk, setTalk] = useState(false)
  const [error, setError] = useState('')
  const rec = useRef<Recognition | null>(null)
  const want = useRef(false) // should the microphone be on (talk mode restarts it after each phrase)
  const talkRef = useRef(false)
  const speakingRef = useRef(false)
  const optsRef = useRef(opts)
  useEffect(() => { optsRef.current = opts })
  const speaker = useMemo(() => new StreamSpeaker((s) => { speakingRef.current = s; setSpeaking(s) }, typeof navigator !== 'undefined' ? navigator.language : undefined), [])

  const begin = useCallback(() => {
    if (!Ctor || rec.current) return
    const r = new Ctor()
    r.lang = navigator.language || 'en-US'
    r.continuous = false
    r.interimResults = true
    let heard = ''
    let finalText = ''
    let bargedIn = false
    const barge = () => {
      if (bargedIn) return
      bargedIn = true
      if (speakingRef.current) speaker.cancel()
      optsRef.current.onBargeIn()
    }
    r.onspeechstart = () => { if (talkRef.current) barge() }
    r.onresult = (e) => {
      const t = transcriptOf(e)
      heard = t.text
      if (t.text) barge()
      if (t.final) finalText = t.text
      optsRef.current.onInterim(t.text)
    }
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        want.current = false
        talkRef.current = false
        setTalk(false)
        setError('Microphone access was blocked. Allow it in the browser settings to use voice.')
      } else if (e.error === 'audio-capture') {
        want.current = false
        setError('No microphone was found.')
      } else if (e.error === 'network') {
        want.current = false
        setError('Speech recognition needs a network connection.')
      }
    }
    r.onend = () => {
      rec.current = null
      setListening(false)
      const text = (finalText || heard).trim()
      if (text) optsRef.current.onFinal(text)
      else optsRef.current.onInterim('')
      if (want.current && talkRef.current) window.setTimeout(() => { if (want.current && !rec.current) begin() }, text ? 250 : 400)
      else want.current = false
    }
    rec.current = r
    try {
      r.start()
      setListening(true)
      setError('')
    } catch {
      rec.current = null
    }
  }, [Ctor, speaker])

  const stopMic = useCallback(() => {
    want.current = false
    rec.current?.stop()
  }, [])

  const toggleMic = useCallback(() => {
    if (!Ctor) { setError(VOICE_MISSING); return }
    if (rec.current) { stopMic(); return }
    want.current = true
    speaker.cancel() // talking over the voice stops it
    begin()
  }, [Ctor, begin, speaker, stopMic])

  const toggleTalk = useCallback(() => {
    if (!Ctor) { setError(VOICE_MISSING); return }
    const next = !talkRef.current
    talkRef.current = next
    setTalk(next)
    if (next) { want.current = true; begin() } else { stopMic(); speaker.cancel() }
  }, [Ctor, begin, speaker, stopMic])

  const stopSpeaking = useCallback(() => speaker.cancel(), [speaker])

  useEffect(() => () => {
    want.current = false
    rec.current?.abort()
    speaker.cancel()
  }, [speaker])

  return { canListen: !!Ctor, canSpeak, listening, speaking, talk, error, toggleMic, toggleTalk, stopSpeaking, speaker }
}
