import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { LoaderCircle, Play, Square } from 'lucide-react'
import { bySymbol } from './phonemes'
import { excerptPitch } from './pitch'
import { message, type Audition, type Draft, type Mode, type PitchCue, type Settings } from './types'

export type Selection = { start: number; end: number }
export type Clip = {
  text: string
  line: number
  mode?: Mode
  pass_index?: number
  pitch?: PitchCue[]
  before?: string
}

export function rangeOf(el: HTMLTextAreaElement | HTMLInputElement): Selection {
  return { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
}

export function passClip(draft: Draft, pass: number, pitch = draft.settings.pitch): Clip {
  return { text: draft.text, mode: draft.mode, pass_index: pass, line: 0, pitch }
}

export function useFieldSelection(
  ref: RefObject<HTMLTextAreaElement | HTMLInputElement | null>,
  initial?: Selection,
) {
  const [range, setRange] = useState(initial ?? { start: 0, end: 0 })
  useLayoutEffect(() => {
    const el = ref.current!
    if (initial) el.setSelectionRange(initial.start, initial.end)
    const read = () => {
      const next = rangeOf(el)
      setRange((old) => (old.start === next.start && old.end === next.end ? old : next))
    }
    read()
    // Native selectionchange also covers touch handles, keyboard navigation,
    // setRangeText and focus restored after a modal closes.
    el.addEventListener('selectionchange', read)
    return () => el.removeEventListener('selectionchange', read)
  }, [initial, ref])
  return range
}

export function excerpt(value: string, { start, end }: Selection): Clip {
  const from = start ? value.lastIndexOf('\n', start - 1) + 1 : 0
  const to = value.indexOf('\n', start)
  const text = start !== end ? value.slice(start, end) : value.slice(from, to < 0 ? undefined : to)
  const line = value
    .slice(0, from)
    .split('\n')
    .filter((s) => s.trim()).length
  return { text: text.trim(), line, before: value.slice(0, start !== end ? start : from) }
}

// Marks change a nearby sound. Demonstrate one in context instead of sending
// a silent stress mark or a tone arrow to the model on its own.
export function playable(clip: Clip): Clip {
  const sound = bySymbol.get(clip.text)
  if (clip.mode === 'text' || sound?.category !== 'Marks') return clip
  return { ...clip, text: sound.phones, pitch: [] }
}

export function useAudition(load: Audition, settings: Settings) {
  const context = useRef<AudioContext | null>(null)
  const current = useRef<AbortController | null>(null)
  const last = useRef<{ key: string; buffer: AudioBuffer } | null>(null)
  const [active, setActive] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const stop = useCallback(() => {
    current.current?.abort()
    current.current = null
    setActive('')
    setLoading(false)
    setError('')
  }, [])

  useEffect(() => {
    // The take transport and the short preview should never speak over one another.
    document.addEventListener('play', stop, true)
    return () => {
      document.removeEventListener('play', stop, true)
      current.current?.abort()
      void context.current?.close()
    }
  }, [stop])

  async function toggle(id: string, clip: Clip) {
    stop()
    if (active === id || !clip.text) return
    const request = new AbortController()
    current.current = request
    const { signal } = request
    setActive(id)
    setLoading(true)
    try {
      document.querySelector<HTMLAudioElement>('.transport audio')?.pause()
      // Unlock audio during the user's click, before waiting for inference.
      const ctx = (context.current ??= new AudioContext())
      await ctx.resume()
      if (signal.aborted) return
      const mode = clip.mode ?? 'phonemes'
      const pitch = clip.pitch ?? settings.pitch
      const params = {
        text: clip.text,
        mode,
        pass_index: clip.pass_index,
        settings: {
          ...settings,
          sentence_speeds: settings.sentence_speeds.slice(clip.line),
          ...(pitch && { pitch: excerptPitch(pitch, clip.pass_index ? '' : (clip.before ?? ''), mode) }),
        },
      }
      const key = JSON.stringify(params)
      let buffer = last.current?.key === key ? last.current.buffer : null
      if (!buffer) {
        const data = await load(params, signal)
        if (signal.aborted) return
        buffer = await ctx.decodeAudioData(data)
        if (signal.aborted) return
        last.current = { key, buffer }
      }
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      source.onended = () => {
        source.disconnect()
        if (!signal.aborted) stop()
      }
      source.start()
      signal.addEventListener('abort', () => source.stop(), { once: true })
      setLoading(false)
    } catch (e) {
      if (signal.aborted) return
      stop()
      setError(message(e))
    }
  }
  return { toggle, stop, active, loading, error }
}
export type Player = ReturnType<typeof useAudition>

export function Listen({
  player,
  clip,
  label,
  id = 'selection',
  className = 'basic',
  iconOnly = false,
}: {
  player: Player
  clip: Clip
  label: string
  id?: string
  className?: string
  iconOnly?: boolean
}) {
  const audio = playable(clip)
  const playing = player.active === id
  const action = playing ? 'Stop preview' : audio.text && audio.text !== clip.text ? 'Play example' : label
  return (
    <button
      className={className + ' audition' + (playing ? ' active' : '')}
      disabled={!playing && !audio.text}
      aria-label={action}
      title={
        playing
          ? action
          : iconOnly
            ? label
            : id === 'selection'
              ? 'Listen in the current voice without saving a take (Alt + Enter)'
              : 'Listen in the current voice without saving a take'
      }
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void player.toggle(id, audio)}
    >
      {playing ? (
        player.loading ? (
          <LoaderCircle className="spin" />
        ) : (
          <Square fill="currentColor" />
        )
      ) : (
        <Play fill="currentColor" />
      )}
      {!iconOnly && (playing && player.loading ? 'Preparing…' : action)}
    </button>
  )
}
