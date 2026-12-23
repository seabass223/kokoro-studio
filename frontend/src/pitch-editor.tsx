import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { Listen, passClip, type Player, type Selection } from './audition'
import { Range } from './controls'
import { Curve, CurveIcon } from './curve'
import { Dialog } from './dialog'
import { focusWord, initialFocus, matches, naturalPitch, type Focus } from './pitch'
import { bySymbol } from './phonemes'
import { message, type AnalyzePitch, type Draft, type PitchCue, type PitchTrace, type Preview } from './types'

interface Props {
  draft: Draft
  preview: Preview
  range: Selection
  inPreview: boolean
  player: Player
  analyzePitch: AnalyzePitch
  apply: (pitch: PitchCue[], index: number) => void
  close: () => void
}

export function PitchEditor({ draft, preview, range, inPreview, player, analyzePitch, apply, close }: Props) {
  const { pitch_targets: targets, pitch_presets: presets, plan } = preview
  const [focus, setFocus] = useState(() => initialFocus(draft, preview, range, inPreview))
  const [cues, setCues] = useState(draft.settings.pitch ?? [])
  const [loaded, setLoaded] = useState<{ pass: number; trace: PitchTrace } | null>(null)
  const [problem, setProblem] = useState('')
  const [retry, setRetry] = useState(0)
  const selected = useRef<HTMLButtonElement>(null)
  const { index, first, last } = focus
  const t = targets[index]
  const pass = t.pass_index
  const whole = first === 0 && last === t.phones.length - 1
  const find = (i: number) => cues.find((c) => matches(c, targets[i], draft.mode))
  const cue = find(index)
  const trace = loaded?.pass === pass ? loaded.trace : null
  const natural = trace && naturalPitch(trace, t, focus)
  const preset = cue?.preset ? presets[cue.preset] : undefined
  const strength = cue?.strength ?? 1
  const missing = cues.filter(
    (c) =>
      !targets.some(
        (t) => matches(c, t, draft.mode) && (c.phone_end ?? c.phone_start ?? 1) <= t.phones.length,
      ),
  )
  const clip = passClip(draft, pass, cues)
  useEffect(() => {
    const controller = new AbortController()
    setProblem('')
    analyzePitch(
      { text: draft.text, mode: draft.mode, settings: draft.settings, pass_index: pass },
      controller.signal,
    )
      .then((trace) => {
        if (!controller.signal.aborted) setLoaded({ pass, trace })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setProblem(message(e))
      })
    return () => controller.abort()
  }, [pass, analyzePitch, draft, retry])
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [index])
  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'Enter' && !e.repeat) {
        e.preventDefault()
        void player.toggle('pitch-edit', clip)
      }
    }
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [player, clip])

  function change(next: PitchCue[]) {
    player.stop()
    setCues(next)
  }
  function choose(i: number) {
    if (i < 0 || i >= targets.length) return
    player.stop()
    setFocus(focusWord(targets[i], i, find(i)))
  }
  function put(shape: Partial<PitchCue>, span: Focus = focus) {
    const all = span.first === 0 && span.last === t.phones.length - 1
    const next: PitchCue = {
      word: t.word,
      occurrence: t.occurrence,
      strength,
      ...shape,
      phone_start: all ? undefined : span.first + 1,
      phone_end: all ? undefined : span.last + 1,
    }
    change([...cues.filter((c) => c !== cue), next])
  }
  function sounds(from: number, to: number) {
    const span = { index, first: Math.min(from, to), last: Math.max(from, to) }
    setFocus(span)
    if (cue) put(cue, span)
  }
  const points = cue?.points ?? preset?.points ?? natural?.points
  return (
    <Dialog title="Pitch editor" wide close={close}>
      <div className="pitch-editor">
        <div className="pitch-location">
          <button
            className="icon-btn"
            aria-label="Previous word"
            disabled={!index}
            onClick={() => choose(index - 1)}
          >
            <ChevronLeft />
          </button>
          <select
            aria-label="Pitch line"
            value={pass}
            onChange={(e) => choose(targets.findIndex((w) => w.pass_index === Number(e.target.value)))}
          >
            {plan.chunks.map((c, i) => (
              <option key={i} value={i + 1}>
                {plan.chunks.length > 1 ? i + 1 + ' · ' : ''}
                {draft.mode === 'phonemes' ? c.phonemes : c.text}
              </option>
            ))}
          </select>
          <button
            className="icon-btn"
            aria-label="Next word"
            disabled={index === targets.length - 1}
            onClick={() => choose(index + 1)}
          >
            <ChevronRight />
          </button>
          <button className="quiet pitch-reset-all" disabled={!cues.length} onClick={() => change([])}>
            Reset all{cues.length > 0 ? ' (' + cues.length + ')' : ''}
          </button>
        </div>
        <div className="pitch-words" role="group" aria-label="Choose a word">
          {targets.map(
            (w, i) =>
              w.pass_index === pass && (
                <button
                  ref={i === index ? selected : undefined}
                  key={i}
                  className={find(i) ? 'has-pitch' : ''}
                  aria-pressed={i === index}
                  title={'Occurrence ' + w.occurrence + ' · ' + w.phones.join('')}
                  onClick={() => choose(i)}
                >
                  {w.word}
                </button>
              ),
          )}
        </div>
        <div className="pitch-sounds" role="group" aria-label="Choose sounds">
          <button aria-pressed={whole} onClick={() => sounds(0, t.phones.length - 1)}>
            Whole word
          </button>
          {t.phones.map((phone, i) => {
            const hint = bySymbol.get(phone.replace(/[ˈˌːʰʲ̃↓→↗↘]/gu, ''))
            return (
              <button
                key={i}
                className="sound"
                title={(hint?.hint ?? phone) + ' · Shift-click to extend'}
                aria-label={'Sound ' + (i + 1) + ' · ' + phone}
                aria-pressed={!whole && first <= i && last >= i}
                onClick={(e) => sounds(e.shiftKey && !whole ? first : i, i)}
              >
                {phone}
              </button>
            )
          })}
        </div>
        <div className="pitch-meta">
          <b>{preset?.label ?? (cue ? 'Custom' : 'Natural pitch')}</b>
          {natural && (
            <span title="Starting pitch before effects">
              {natural.hz} Hz · {natural.ms} ms
            </span>
          )}
          <span className="pitch-legend original">Natural</span>
          {strength > 0 && strength < 1 && <span className="pitch-legend blended">Blend</span>}
          <span className="pitch-legend target">Target</span>
        </div>
        {problem ? (
          <div className="pitch-message" role="alert">
            {problem}
            <button className="link" onClick={() => setRetry((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : !trace ? (
          <div className="pitch-message" role="status">
            <LoaderCircle className="spin" />
            Reading the voice’s pitch…
          </div>
        ) : natural && points ? (
          <Curve
            natural={natural.values}
            points={points}
            strength={cue ? strength : 0}
            change={(points) => put({ points })}
          />
        ) : (
          <div className="pitch-message">
            Too little voiced sound to bend here. Choose a vowel or the whole word.
          </div>
        )}
        <div className="pitch-presets" role="group" aria-label="Pitch presets">
          {Object.entries(presets).map(([id, p]) => (
            <button
              key={id}
              title={p.use}
              disabled={!natural}
              aria-pressed={cue?.preset === id}
              onClick={() => put({ preset: id })}
            >
              <CurveIcon points={p.points} />
              {p.label}
            </button>
          ))}
        </div>
        <div className="pitch-detail">
          <span>{preset?.use ?? 'Drag points up or down in semitones. Zero is the starting pitch.'}</span>
          <button
            className="quiet"
            disabled={!cue}
            onClick={() => {
              change(cues.filter((c) => c !== cue))
              setFocus(focusWord(t, index))
            }}
          >
            <RotateCcw />
            Reset word
          </button>
        </div>
        <div className="pitch-strength">
          <span>Strength</span>
          <Range
            label="Pitch strength"
            disabled={!cue}
            value={Math.round(strength * 100)}
            onChange={(n) => put({ ...cue, strength: n / 100 })}
          />
          <output>{Math.round(strength * 100)}%</output>
        </div>
        {!!missing.length && (
          <div className="pitch-unmatched">
            Skipped
            {missing.map((c, i) => (
              <button
                key={i}
                onClick={() => change(cues.filter((x) => x !== c))}
                title="Remove unmatched edit"
              >
                {c.word} #{c.occurrence ?? 1}
                <X size={14} />
              </button>
            ))}
          </div>
        )}
        {(player.error || cues.length > 256) && (
          <p role="alert" className="danger-text">
            {player.error || 'Use up to 256 pitch edits per script.'}
          </p>
        )}
        <div className="pitch-actions">
          <Listen player={player} clip={{ ...clip, pitch: [] }} id="pitch-original" label="Play original" />
          <Listen player={player} clip={clip} id="pitch-edit" label="Play edit" />
          <button
            className="primary"
            disabled={cues.length > 256}
            onClick={() => {
              const lastEdit = cues.at(-1)
              const edited =
                lastEdit && !cue ? targets.findIndex((w) => matches(lastEdit, w, draft.mode)) : index
              apply(cues, edited < 0 ? index : edited)
            }}
          >
            <Check />
            Apply pitch
          </button>
        </div>
        <p className="pitch-help">
          Hear the full line without saving a take. <kbd>Alt + Enter</kbd> plays the edit.
        </p>
      </div>
    </Dialog>
  )
}
