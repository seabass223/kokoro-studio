import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  Clock3,
  Eye,
  FileText,
  Keyboard,
  Languages,
  ListMusic,
  Pencil,
  Plus,
  Settings2,
  Spline,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import {
  message,
  percent,
  type AnalyzePitch,
  type Audition,
  type Catalog,
  type Draft,
  type Edit,
  type PauseCue,
  type Plan,
  type Preview,
  type Settings,
} from './types'
import { Blank, NumberBox, Range, Toggle } from './controls'
import { Dialog } from './dialog'
import {
  excerpt,
  Listen,
  passClip,
  playable,
  rangeOf,
  useAudition,
  useFieldSelection,
  type Player,
  type Selection,
} from './audition'
import { KeyboardDialog, SoundField, SoundGuide } from './keyboard'
import { bySymbol } from './phonemes'
import { PitchEditor } from './pitch-editor'
import { appliedPitch, scriptRanges } from './pitch'
import { ScriptMarks, ScriptPitch } from './script-pitch'

type Cue = {
  kind: 'pronunciation' | 'pause'
  word: string
  occurrence?: number
  index?: number
  line?: number
}
type Tab = 'Timing' | 'Pronunciations' | 'Pauses'
type OptionDialog =
  | 'options'
  | 'preview'
  | Cue
  | { kind: 'keyboard'; range: Selection }
  | { kind: 'pitch'; range: Selection; inPreview: boolean }
type Check = (settings: Settings, text?: string) => Promise<Preview>
const canonical = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .trim()
    .replace(/[ \t]+/g, ' ')
function occurrenceAt(before: string, word: string) {
  if (!word) return 1
  const plain = before
    .replace(/\[([^\[\]\r\n]+)\]\(\/[^/\r\n]+\/\)/g, '$1')
    .replace(/\[\d+ms(?:@\d+ms)?\]/gi, '')
  const phrase = canonical(word).replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
  const boundary = String.raw`[\p{L}\p{N}_']`
  return (
    1 +
    (
      canonical(plain).match(new RegExp('(?<!' + boundary + ')' + phrase + '(?!' + boundary + ')', 'gu')) ??
      []
    ).length
  )
}

function CueEditor({
  cue,
  settings,
  edit,
  close,
  check,
  player,
}: {
  cue: Cue
  settings: Settings
  edit: Edit
  close: () => void
  check: Check
  player: Player
}) {
  const [word, setWord] = useState(cue.word)
  const pronunciation = cue.kind === 'pronunciation'
  const current = cue.index === undefined ? undefined : settings.pauses[cue.index]
  const [phones, setPhones] = useState(settings.pronunciations[cue.word] ?? '')
  const [ms, setMs] = useState(current?.ms ?? 180)
  const [count, setCount] = useState(current?.occurrence ?? cue.occurrence ?? 1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = useRef(0)
  function updateWord(set: (value: string) => void, value: string) {
    changed.current++
    set(value)
    setError('')
  }
  async function fromSpelling() {
    const revision = changed.current
    setBusy(true)
    setError('')
    player.stop()
    try {
      const reading = await check({ ...settings, pronunciations: {}, pauses: [] }, word)
      if (changed.current !== revision) return
      const value = reading.plan.chunks.map((c) => c.phonemes).join(' ')
      if (value.length > 510) throw Error('Choose a shorter word or phrase.')
      setPhones(value)
    } catch (e) {
      if (changed.current === revision) setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function apply() {
    let patch: Partial<Settings>
    if (pronunciation) {
      const dict = { ...settings.pronunciations }
      if (cue.index !== undefined) delete dict[cue.word]
      if (Object.keys(dict).some((k) => canonical(k) === canonical(word))) {
        setError('This word already has a pronunciation. Edit the existing entry.')
        return
      }
      patch = { pronunciations: { ...dict, [word.trim()]: phones.trim() } }
    } else {
      const pauses = [...settings.pauses]
      const anchor_ms =
        current && canonical(current.after) === canonical(word) && current.occurrence === count
          ? current.anchor_ms
          : null
      pauses[cue.index ?? pauses.length] = { after: word.trim(), ms, occurrence: count, anchor_ms }
      patch = { pauses }
    }
    setBusy(true)
    try {
      await check({ ...settings, ...patch })
      edit(patch)
      close()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={pronunciation ? 'Pronunciation' : 'Pause after a word'} wide={pronunciation} close={close}>
      <div className={'form-body' + (pronunciation ? ' pronunciation-form' : '')}>
        <div className="word-field">
          <label>
            Word or phrase
            <input
              className="field"
              data-focus={!word ? true : undefined}
              value={word}
              maxLength={100}
              placeholder={pronunciation ? "I'd" : 'does'}
              onChange={(e) => updateWord(setWord, e.target.value)}
            />
          </label>
          {pronunciation && (
            <button
              className="basic"
              title="Replace the phonemes below with the default reading of this word or phrase"
              disabled={busy || !word.trim()}
              onClick={fromSpelling}
            >
              From spelling
            </button>
          )}
        </div>
        {pronunciation ? (
          <SoundField
            value={phones}
            change={(value) => updateWord(setPhones, value)}
            player={player}
            focus={!!word}
            line={cue.line}
            apply={() => {
              if (word.trim() && phones.trim() && !busy) void apply()
            }}
          />
        ) : (
          <>
            <div className="option-row">
              <span>Occurrence</span>
              <NumberBox label="Occurrence" min={1} max={6000} value={count} onChange={setCount} />
            </div>
            <div className="option-row">
              <span>Extra pause</span>
              <NumberBox label="Pause duration" min={1} max={10000} unit="ms" value={ms} onChange={setMs} />
            </div>
            <p>
              Count matching words from the beginning of the script. The pause stays with this voice and
              applies only when the word appears.
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="danger-text">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="basic" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            onClick={apply}
            disabled={busy || !word.trim() || (pronunciation && !phones.trim())}
          >
            Apply {pronunciation ? 'pronunciation' : 'pause'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function Options({ s, edit, catalog }: { s: Settings; edit: Edit; catalog: Catalog }) {
  return (
    <>
      <div className="option-row">
        <span>Pronunciation language</span>
        <select
          className="field"
          aria-label="Pronunciation language"
          value={s.language}
          onChange={(e) => edit({ language: e.target.value })}
        >
          {Object.entries(catalog.languages).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
              {['ja', 'zh'].includes(id) ? ' · phonemes' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="option-row">
        <span>Pauses and gaps</span>
        <select
          className="field"
          aria-label="Pauses and gaps"
          value={s.pause_clock}
          onChange={(e) => edit({ pause_clock: e.target.value as Settings['pause_clock'] })}
        >
          <option value="output">After varispeed</option>
          <option value="source">Before varispeed</option>
        </select>
      </div>
      {s.anchor_source_sha256 && (
        <p>
          This voice has measured timing for its original audio. Other readings use automatic word alignment.
        </p>
      )}
      <div className="option-row">
        <span>Lead silence</span>
        <NumberBox
          label="Lead silence"
          min={0}
          max={10000}
          value={s.lead_ms}
          unit="ms"
          onChange={(lead_ms) => edit({ lead_ms })}
        />
      </div>
      <div className="option-row">
        <span>Tail silence</span>
        <NumberBox
          label="Tail silence"
          min={0}
          max={10000}
          value={s.tail_ms}
          unit="ms"
          onChange={(tail_ms) => edit({ tail_ms })}
        />
      </div>
      <div className="option-row">
        <Toggle
          on={s.style_row !== null}
          label="Fix style row"
          update={(on) => edit({ style_row: on ? 100 : null })}
        />
        {s.style_row !== null ? (
          <NumberBox
            label="Style row"
            min={1}
            max={510}
            value={s.style_row}
            onChange={(style_row) => edit({ style_row })}
          />
        ) : (
          <span className="muted">Automatic</span>
        )}
      </div>
      <p>
        Automatic selects a style vector by phoneme count. A fixed row uses the same vector at every length.
      </p>
      <div className="option-row">
        <span>WAV sample rate</span>
        <select
          className="field"
          aria-label="WAV sample rate"
          value={s.output_hz}
          onChange={(e) => edit({ output_hz: Number(e.target.value) as Settings['output_hz'] })}
        >
          <option value={24000}>24 kHz · native</option>
          <option value={48000}>48 kHz</option>
        </select>
      </div>
      <div className="option-row room-seed">
        <span>Room seed</span>
        <NumberBox
          label="Room seed"
          min={0}
          max={2147483647}
          value={s.room_seed}
          onChange={(room_seed) => edit({ room_seed })}
        />
      </div>
      <p>The seed controls stereo reflections. The dry voice stays the same.</p>
    </>
  )
}

function Pronunciation({
  chunk,
  pair,
  offset,
  pick,
  select,
}: {
  chunk: Plan['chunks'][number]
  pair: boolean
  offset: number
  pick: Selection | null
  select: (range: Selection) => void
}) {
  const words = chunk.text.trim().split(/\s+/)
  const sounds = chunk.phonemes.split(' ')
  const pauses = new Map(chunk.pauses.map((m) => [m.position, m.ms]))
  let position = 0
  const groups = sounds.map((sound) => {
    const start = offset + position
    position += Array.from(sound).length
    return { sound, start, end: offset + position, pause: pauses.get(position++) }
  })
  // Expansions, split sentences and pauses inside a sound group need the original sequence.
  if (
    pair &&
    words.length === sounds.length &&
    words.every((w) => /^\p{L}+(?:['’]\p{L}+)*[.!?,;:…]*$/u.test(w)) &&
    groups.every((g) => g.sound) &&
    groups.filter((g) => g.pause).length === chunk.pauses.length
  ) {
    return (
      <div className="sound-groups">
        {groups.map(({ sound, pause, start, end }, i) => (
          <div className="sound-group" key={i}>
            <button
              className="sound-word"
              title={'Select the sounds in ' + words[i]}
              aria-pressed={pick?.start === start && pick.end === end}
              onMouseDown={(e) => {
                // Clicking a non-selectable label can otherwise leave an old
                // text range active and prevent selecting this whole word.
                if (e.button === 0 && !e.shiftKey) window.getSelection()?.removeAllRanges()
              }}
              onClick={(e) => {
                const range = window.getSelection()
                if (e.detail && range && !range.isCollapsed) return
                range?.removeAllRanges()
                select({ start, end })
              }}
            >
              {words[i]}
              <strong data-offset={start}>{sound}</strong>
            </button>
            {pause && (
              <span className="sound-pause">
                Pause<strong>{pause} ms</strong>
              </span>
            )}
          </div>
        ))}
      </div>
    )
  }
  // One text node per uninterrupted run also keeps long raw scripts selectable.
  const breaks = [0, ...new Set([...pauses.keys(), chunk.phonemes.length])]
  return (
    <div className="phone-line">
      {breaks.slice(1).map((end, i) => (
        <span key={end}>
          <span data-offset={offset + breaks[i]}>{chunk.phonemes.slice(breaks[i], end)}</span>
          {pauses.has(end) && <small>Pause {pauses.get(end)} ms</small>}
        </span>
      ))}
    </div>
  )
}

function PreviewPanel({
  preview,
  error,
  raw,
  player,
  close,
  edit,
  pitch,
}: {
  preview: Preview | null
  error: string
  raw: boolean
  player: Player
  close: () => void
  edit: (text: string, range?: Selection) => void
  pitch: (range: Selection) => void
}) {
  const plan = preview?.plan
  const el = useRef<HTMLDivElement>(null)
  const [pick, select] = useState<Selection | null>(null)
  useEffect(() => {
    function readSelection() {
      const selection = window.getSelection()
      if (!el.current || !selection?.rangeCount || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      if (!el.current.contains(range.commonAncestorContainer)) return
      // Match only the sound text nodes. Word labels, pause badges and speeds
      // are visible between them but must never reach the model.
      const hits = [...el.current.querySelectorAll<HTMLElement>('[data-offset]')].filter((node) =>
        range.intersectsNode(node.firstChild!),
      )
      if (!hits.length) return
      const first = hits[0],
        last = hits[hits.length - 1]
      const start =
        Number(first.dataset.offset) + (first.firstChild === range.startContainer ? range.startOffset : 0)
      const end =
        Number(last.dataset.offset) +
        (last.firstChild === range.endContainer ? range.endOffset : last.textContent!.length)
      if (start < end) select({ start, end })
    }
    document.addEventListener('selectionchange', readSelection)
    return () => document.removeEventListener('selectionchange', readSelection)
  }, [])
  const script = preview?.phoneme_script ?? ''
  const lines = script.split('\n')
  // The editable script also contains pause markup. Keep interior pauses and
  // skip cues just outside the selected sound boundaries.
  const offsets = useMemo(
    () =>
      [...script.matchAll(/\[\d+ms(?:@\d+ms)?\]|[\s\S]/gi)]
        .filter((m) => m[0].length === 1)
        .map((m) => m.index),
    [script],
  )
  const range = pick ? { start: offsets[pick.start], end: offsets[pick.end - 1] + 1 } : undefined
  const selection = range
    ? { ...excerpt(script, range), pitch: preview?.phoneme_pitch }
    : { text: '', line: 0 }
  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'Enter' && selection.text) {
        e.preventDefault()
        void player.toggle('selection', playable(selection))
      }
    }
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [player, selection])
  let offset = 0
  return (
    <Dialog title="Phoneme preview" wide close={close}>
      <div className="plan" ref={el}>
        {error ? (
          <p role="alert" className="danger-text">
            {error}
          </p>
        ) : !plan ? (
          <p>Preparing phonemes…</p>
        ) : (
          <>
            <p>
              Each symbol represents a sound. The mark ˈ adds stress. Listen in your current voice without
              saving a take.
            </p>
            {plan.chunks.map((c, i) => {
              const base = offset
              offset += c.phonemes.length + 1
              const whole =
                plan.chunks[i - 1]?.sentence !== c.sentence && plan.chunks[i + 1]?.sentence !== c.sentence
              return (
                <div className="pass" key={i}>
                  <div className="pass-heading">
                    <b>Sentence {c.sentence}</b>
                    <span>Speed {percent(c.speed)}</span>
                    <Listen
                      id={'pass:' + i}
                      className="quiet"
                      player={player}
                      clip={
                        preview?.request.settings.pitch?.length
                          ? {
                              text: preview.request.text,
                              mode: preview.request.mode,
                              line: 0,
                              pass_index: i + 1,
                            }
                          : { text: whole ? lines[c.sentence - 1] : c.phonemes, line: c.sentence - 1 }
                      }
                      label={whole ? 'Play sentence' : 'Play part'}
                    />
                  </div>
                  {!raw && <p>{c.text}</p>}
                  <Pronunciation chunk={c} pair={!raw && whole} offset={base} pick={pick} select={select} />
                </div>
              )
            })}
            {plan.warnings.map((w, i) => (
              <p className="warning" key={i}>
                {w}
              </p>
            ))}
            <div className="preview-pick">
              <div className="sound-bar">
                {selection.text ? (
                  <code title={selection.text}>{selection.text}</code>
                ) : (
                  <span>Selected sounds</span>
                )}
                <Listen player={player} clip={selection} label="Play selection" />
              </div>
              {selection.text || player.error ? (
                <SoundGuide text={selection.text} player={player} line={selection.line} />
              ) : (
                <div className="sound-tip">
                  {raw ? 'Highlight symbols' : 'Choose a word or highlight symbols'} to play them and see
                  examples.
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <div className="actions">
        <button className="basic" onClick={close}>
          Close
        </button>
        {pick && (
          <button className="basic" onClick={() => pitch(pick)}>
            <Spline />
            Pitch
          </button>
        )}
        {!raw && script.length > 6000 && <p>Split your script to edit more than 6,000 phoneme symbols.</p>}
        {!raw && (
          <button
            disabled={!preview || !!error || script.length > 6000}
            className="primary"
            onClick={() => edit(script, range)}
          >
            <AudioLines />
            Edit as phonemes
          </button>
        )}
      </div>
    </Dialog>
  )
}

function Timing({ s, edit, plan, problem }: { s: Settings; edit: Edit; plan?: Plan; problem: string }) {
  const lines = plan?.chunks.filter((c, i, list) => c.sentence !== list[i - 1]?.sentence) ?? []
  const speeds = s.sentence_speeds
  function changeSpeed(index: number, n: number | null) {
    const next = Array.from({ length: Math.max(speeds.length, index + 1) }, (_, i) =>
      i === index ? n : (speeds[i] ?? null),
    )
    while (next.length && next[next.length - 1] === null) next.pop()
    edit({ sentence_speeds: next })
  }
  return (
    <>
      <div className="timing-main">
        <div className="speed-line">
          <span>All lines</span>
          <Range
            label="Set speed for all sentences"
            min={50}
            max={200}
            value={100 * s.speed}
            step={0.1}
            onChange={(v) => edit({ speed: v / 100, sentence_speeds: [] })}
          />
          <NumberBox
            label="All lines speed"
            value={s.speed * 100}
            min={50}
            max={200}
            step={0.1}
            unit="%"
            onChange={(v) => edit({ speed: v / 100, sentence_speeds: [] })}
          />
        </div>
        <div className="gap">
          <span>Line gap</span>
          <NumberBox
            label="Line gap"
            value={s.gap_ms}
            min={0}
            max={10000}
            unit="ms"
            onChange={(gap_ms) => edit({ gap_ms })}
          />
        </div>
      </div>
      <div className="line-settings">
        {lines.map((line, i) => (
          <div className="sentence" key={i}>
            <span className="index">{String(i + 1).padStart(2, '0')}</span>
            <span title={line.text}>{line.text}</span>
            <NumberBox
              label={'Sentence ' + (i + 1) + ' speed'}
              min={50}
              max={200}
              step={0.1}
              unit="%"
              value={(speeds[i] ?? s.speed) * 100}
              onChange={(v) => changeSpeed(i, v / 100)}
            />
            <button
              className="icon-btn"
              title="Use all-lines speed"
              disabled={speeds[i] == null}
              aria-label={'Reset sentence ' + (i + 1) + ' speed'}
              onClick={() => changeSpeed(i, null)}
            >
              <X />
            </button>
          </div>
        ))}
        {!lines.length && (
          <div className={'empty-line ' + (problem ? 'danger-text' : '')}>
            {problem || 'Sentence speeds appear here as you type.'}
          </div>
        )}
        {lines.length > 0 && speeds.length > lines.length && (
          <button
            className="link extra-speeds"
            onClick={() => edit({ sentence_speeds: speeds.slice(0, lines.length) })}
          >
            Clear unused sentence speeds
          </button>
        )}
      </div>
    </>
  )
}

export function Script({
  draft,
  patch,
  catalog,
  preview,
  problem,
  check,
  audition,
  analyzePitch,
  compact = false,
}: {
  draft: Draft
  patch: (p: Partial<Draft>) => void
  catalog: Catalog
  preview: Preview | null
  problem: string
  check: Check
  audition: Audition
  analyzePitch: AnalyzePitch
  compact?: boolean
}) {
  const [tab, setTab] = useState<Tab>('Timing')
  const [dialog, setDialog] = useState<OptionDialog | null>(null)
  const textArea = useRef<HTMLTextAreaElement>(null)
  const returnToEdit = useRef<{ index: number; end: number } | null>(null)
  const selection = useFieldSelection(textArea)
  const s = draft.settings
  const player = useAudition(audition, s)
  useEffect(() => player.stop(), [player.stop, dialog, draft.text, draft.mode, s])
  const edit: Edit = (changes) => patch({ settings: { ...s, ...changes } })
  const raw = draft.mode === 'phonemes'
  const highlighted = selection.start !== selection.end
  const currentPreview =
    draft.text.trim() === preview?.request.text && draft.mode === preview.request.mode ? preview : null
  const ranges = useMemo(
    () => scriptRanges(draft.text, currentPreview?.pitch_targets ?? []),
    [draft.text, currentPreview?.pitch_targets],
  )
  const edits = useMemo(
    () =>
      s.pitch?.length && currentPreview && ranges.length ? appliedPitch(draft, currentPreview, ranges) : [],
    [currentPreview, draft, ranges, s.pitch],
  )
  useLayoutEffect(() => {
    // The editor can move to a different pass. Keep the script caret,
    // visible annotation and Play line pointed at the applied change.
    const target = returnToEdit.current
    const field = textArea.current
    if (dialog || !target || !field) return
    returnToEdit.current = null
    field.focus({ preventScroll: true })
    field.setSelectionRange(target.end, target.end)
    const mark = field.parentElement?.querySelector('mark[data-target="' + target.index + '"]')
    if (!mark) return
    const rect = mark.getBoundingClientRect()
    const area = field.getBoundingClientRect()
    if (rect.top < area.top || rect.bottom > area.bottom) {
      field.scrollTop += rect.top - area.top - (area.height - rect.height) / 2
    }
  }, [dialog])
  let clip = excerpt(draft.text, selection)
  if (!raw) {
    clip.mode = 'text'
    if (!highlighted) clip.text = ''
    // Use sentence positions in the preview when the selection is in plain text.
    let cursor = 0
    for (const c of preview?.plan.chunks ?? []) {
      const start = draft.text.indexOf(c.text, cursor)
      if (start < 0) continue
      if (start > selection.start) break
      clip.line = c.sentence - 1
      cursor = start + c.text.length
    }
  }
  if (!highlighted && edits.length && currentPreview) {
    // Play line follows the caret, even at offset zero. Reuse the full pass
    // so repeats, sentence speeds and pitch match the editor's Play edit.
    const index = ranges.findLastIndex((word) => word && word.start <= selection.start)
    clip = passClip(draft, currentPreview.pitch_targets[Math.max(0, index)].pass_index)
  }
  const sound = raw && highlighted ? bySymbol.get(clip.text) : undefined
  const entries = Object.entries(s.pronunciations)
  const openCue = (kind: Cue['kind']) => {
    const field = textArea.current!
    const before = draft.text.slice(0, field.selectionStart)
    const word = draft.text
      .slice(field.selectionStart, field.selectionEnd)
      .trim()
      .replace(/[,.!?;:]+$/g, '')
    const occurrence = occurrenceAt(before, word)
    const index =
      kind === 'pronunciation'
        ? entries.findIndex(([w]) => canonical(w) === canonical(word))
        : s.pauses.findIndex((p) => canonical(p.after) === canonical(word) && p.occurrence === occurrence)
    setTab(kind === 'pronunciation' ? 'Pronunciations' : 'Pauses')
    setDialog({
      kind,
      word: index !== -1 && kind === 'pronunciation' ? entries[index][0] : word,
      index: index < 0 ? undefined : index,
      occurrence,
      line: clip.line,
    })
  }
  function insertPause() {
    const field = textArea.current!
    const pos = field.selectionEnd
    const next = draft.text.slice(0, pos) + '[180ms]' + draft.text.slice(pos)
    patch({ text: next })
    requestAnimationFrame(() => {
      field.focus()
      field.setSelectionRange(pos + 1, pos + 4)
    })
  }
  function editPhonemes(text: string, range?: Selection) {
    patch(
      raw
        ? { text }
        : { text, mode: 'phonemes', settings: { ...s, pitch: currentPreview?.phoneme_pitch ?? s.pitch } },
    )
    setTab('Timing')
    setDialog(null)
    requestAnimationFrame(() => {
      textArea.current?.focus()
      textArea.current?.setSelectionRange(range?.start ?? 0, range?.end ?? 0)
    })
  }
  function editPause(p: PauseCue, i: number, ms: number) {
    edit({ pauses: s.pauses.map((value, j) => (j === i ? { ...p, ms } : value)) })
  }
  const count = (t: Tab) => (t === 'Timing' ? 0 : t === 'Pauses' ? s.pauses.length : entries.length)
  return (
    <>
      <section className="panel script">
        <div className="panel-head">
          <h2>
            <FileText />
            Script
          </h2>
          <div className="switcher">
            {(['text', 'phonemes'] as const).map((m) => (
              <button
                key={m}
                aria-pressed={draft.mode === m}
                onClick={() => {
                  patch({ mode: m })
                  setTab('Timing')
                }}
              >
                {m === 'text' ? 'Text' : 'Phonemes'}
              </button>
            ))}
          </div>
        </div>
        <div className="script-field">
          <div className="script-writing">
            <textarea
              aria-label="Speech script"
              ref={textArea}
              maxLength={6000}
              spellCheck={!raw}
              value={draft.text}
              onChange={(e) => patch({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.altKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void player.toggle('selection', playable(clip))
                }
              }}
              className={'script-copy' + (raw ? ' raw' : '')}
              placeholder={
                raw
                  ? 'Enter Kokoro phonemes, one line per pass…'
                  : 'Type or paste the lines you want to hear…'
              }
            />
            {edits.length > 0 && <ScriptMarks field={textArea} text={draft.text} edits={edits} raw={raw} />}
          </div>
          <div className="script-foot">
            <button
              className="quiet pitch-launch"
              aria-label="Edit pitch"
              title="Highlight a word or sound to shape its pitch"
              disabled={!draft.text.trim()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                setDialog({ kind: 'pitch', range: rangeOf(textArea.current!), inPreview: false })
              }
            >
              <Spline />
              Pitch{!!s.pitch?.length && <b>{s.pitch.length}</b>}
            </button>
            {(raw || highlighted || clip.pass_index || player.active === 'selection') && (
              <Listen
                player={player}
                className="quiet"
                clip={clip}
                label={highlighted ? 'Play selection' : 'Play line'}
              />
            )}
            {edits.length > 0 && (
              <ScriptPitch
                draft={draft}
                edits={edits}
                selection={selection}
                player={player}
                open={(range) => setDialog({ kind: 'pitch', range, inPreview: false })}
              />
            )}
            {!dialog && player.error ? (
              <span className="danger-text" role="alert" title={player.error}>
                {player.error}
              </span>
            ) : (
              raw &&
              (!edits.length || sound) && (
                <span title={sound?.hint}>
                  {sound ? sound.glyph + ' · ' + sound.example : 'Preview only · No take saved'}
                </span>
              )
            )}
            <small>{draft.text.length.toLocaleString()} / 6,000</small>
          </div>
        </div>
        <div className="script-tools">
          {raw ? (
            <button
              className="quiet keyboard-launch"
              onClick={() => setDialog({ kind: 'keyboard', range: rangeOf(textArea.current!) })}
            >
              <Keyboard />
              Sound keyboard
            </button>
          ) : (
            <button
              className="quiet"
              title="Select a word or phrase to set how it is spoken"
              onClick={() => openCue('pronunciation')}
            >
              <Languages />
              Pronounce
            </button>
          )}
          <button
            className="quiet"
            title="Insert a pause at the cursor"
            onClick={raw ? insertPause : () => openCue('pause')}
          >
            <Timer />
            Add pause
          </button>
          <button className="quiet" disabled={!draft.text.trim()} onClick={() => setDialog('preview')}>
            <Eye />
            {compact ? 'Preview' : 'Preview phonemes'}
          </button>
        </div>
      </section>
      <section className="panel delivery">
        <div className="panel-head">
          <h2>
            <Clock3 />
            Delivery
          </h2>
          <button className="quiet language" onClick={() => setDialog('options')}>
            <Languages />
            {raw ? 'Raw phonemes' : catalog.languages[s.language]}
            <ChevronRight />
          </button>
        </div>
        {!raw && (
          <div className="tabs" aria-label="Delivery settings">
            {(['Timing', 'Pronunciations', 'Pauses'] as const).map((t) => (
              <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                {t}
                {count(t) > 0 && <b>{count(t)}</b>}
              </button>
            ))}
          </div>
        )}
        {(tab === 'Timing' || raw) && <Timing s={s} plan={preview?.plan} problem={problem} edit={edit} />}
        {tab === 'Pronunciations' &&
          !raw &&
          (!entries.length ? (
            <Blank button="Add pronunciation" action={() => openCue('pronunciation')}>
              Give names and words a consistent reading.
            </Blank>
          ) : (
            <>
              <div className="edit-list">
                {entries.map(([word, phones], i) => (
                  <div className="edit-row" key={word}>
                    <button
                      className="edit-detail"
                      title="Edit pronunciation"
                      onClick={() => setDialog({ kind: 'pronunciation', word, index: i })}
                    >
                      <span>{word}</span>
                      <code>{phones}</code>
                      <Pencil size={14} />
                    </button>
                    <button
                      className="icon-btn"
                      aria-label={'Remove pronunciation ' + word}
                      onClick={() =>
                        edit({ pronunciations: Object.fromEntries(entries.filter((_, j) => i !== j)) })
                      }
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
              <button
                className="quiet add-line"
                onClick={() => setDialog({ kind: 'pronunciation', word: '' })}
              >
                <Plus />
                Add pronunciation
              </button>
            </>
          ))}
        {tab === 'Pauses' &&
          !raw &&
          (!s.pauses.length ? (
            <Blank button="Add pause" action={() => openCue('pause')}>
              Place extra silence after a word or phrase.
            </Blank>
          ) : (
            <>
              <div className="edit-list">
                {s.pauses.map((p, i) => (
                  <div className="edit-row" key={i}>
                    <button
                      className="edit-detail"
                      onClick={() => setDialog({ kind: 'pause', word: p.after, index: i })}
                    >
                      <span>
                        After <b>{p.after}</b>
                      </span>
                      <small>#{p.occurrence}</small>
                      <Pencil size={14} />
                    </button>
                    <NumberBox
                      label={'Pause after ' + p.after}
                      min={1}
                      max={10000}
                      unit="ms"
                      value={p.ms}
                      onChange={(ms) => editPause(p, i, ms)}
                    />
                    <button
                      className="icon-btn"
                      aria-label={'Remove pause ' + p.after}
                      onClick={() => edit({ pauses: s.pauses.filter((_, j) => i !== j) })}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
              <button className="quiet add-line" onClick={() => setDialog({ kind: 'pause', word: '' })}>
                <Plus />
                Add pause
              </button>
            </>
          ))}
        <div className="delivery-foot">
          {(tab === 'Timing' || raw) && (
            <button className="quiet more-timing" onClick={() => setDialog('options')}>
              <Settings2 />
              More settings
              <ChevronRight />
            </button>
          )}
          {preview?.plan.warnings.length ? (
            <button
              className="warning warning-button"
              title={preview.plan.warnings.join('\n')}
              onClick={() => setDialog('preview')}
            >
              {preview.plan.warnings.length}{' '}
              {preview.plan.warnings.length === 1 ? 'timing note' : 'timing notes'}
              <ChevronRight size={14} />
            </button>
          ) : null}
        </div>
      </section>
      {dialog === 'options' && (
        <Dialog title="Delivery settings" close={() => setDialog(null)}>
          <div className="form-body">
            <Options s={s} edit={edit} catalog={catalog} />
            <div className="actions">
              <button className="primary" onClick={() => setDialog(null)}>
                Done
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {dialog === 'preview' && (
        <PreviewPanel
          raw={raw}
          preview={currentPreview}
          error={problem}
          player={player}
          close={() => setDialog(null)}
          edit={editPhonemes}
          pitch={(range) => setDialog({ kind: 'pitch', range, inPreview: true })}
        />
      )}
      {dialog &&
        typeof dialog === 'object' &&
        (dialog.kind === 'pitch' ? (
          currentPreview?.pitch_targets?.length && !problem ? (
            <PitchEditor
              draft={draft}
              preview={currentPreview}
              range={dialog.range}
              inPreview={dialog.inPreview}
              player={player}
              analyzePitch={analyzePitch}
              close={() => setDialog(null)}
              apply={(pitch, index) => {
                const word = ranges[index]
                returnToEdit.current = word ? { index, end: word.end } : null
                edit({ pitch })
                setDialog(null)
              }}
            />
          ) : (
            <Dialog title="Pitch editor" close={() => setDialog(null)}>
              <p role="status">
                {problem ||
                  (currentPreview
                    ? 'No pitch targets found. Check your script and Studio server version.'
                    : 'Preparing sounds…')}
              </p>
              {!!s.pitch?.length && (
                <button
                  className="quiet"
                  onClick={() => {
                    edit({ pitch: [] })
                    setDialog(null)
                  }}
                >
                  Reset all pitch edits
                </button>
              )}
            </Dialog>
          )
        ) : dialog.kind === 'keyboard' ? (
          <KeyboardDialog
            text={draft.text}
            initial={dialog.range}
            player={player}
            close={() => setDialog(null)}
            apply={editPhonemes}
          />
        ) : (
          <CueEditor
            cue={dialog}
            settings={s}
            edit={edit}
            check={check}
            player={player}
            close={() => setDialog(null)}
          />
        ))}
    </>
  )
}
export function TakeInfo({
  draft,
  patch,
  close,
}: {
  draft: Draft
  patch: (p: Partial<Draft>) => void
  close: () => void
}) {
  return (
    <Dialog title="Take details" close={close}>
      <div className="form-body">
        <label>
          Take name
          <input
            className="field"
            data-focus
            maxLength={100}
            value={draft.title}
            placeholder="Use the first line"
            onChange={(e) => patch({ title: e.target.value })}
          />
        </label>
        <label>
          Project
          <input
            className="field"
            maxLength={100}
            value={draft.project}
            placeholder="Optional project name"
            onChange={(e) => patch({ project: e.target.value })}
          />
        </label>
        <p>Each take is saved automatically with its voice settings and exact phonemes.</p>
        <div className="actions">
          <button className="primary" onClick={close}>
            <ListMusic />
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
