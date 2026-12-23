import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Delete, LoaderCircle, Search, Square, Volume2 } from 'lucide-react'
import {
  excerpt,
  Listen,
  playable,
  rangeOf,
  useFieldSelection,
  type Player,
  type Selection,
} from './audition'
import { bySymbol, categories, findSounds, type Sound } from './phonemes'
import { Dialog } from './dialog'

function Example({ sound }: { sound: Sound }) {
  const [before, letters, after] = sound.parts
  return (
    <span>
      {before}
      {letters && <b>{letters}</b>}
      {after}
    </span>
  )
}

function Hear({ sound, player, line }: { sound: Sound; player: Player; line: number }) {
  const id = 'example:' + sound.symbol
  const playing = player.active === id
  return (
    <button
      className={'hear' + (playing ? ' active' : '')}
      title={playing ? 'Stop example' : sound.hint + ' · ' + sound.phones}
      aria-label={playing ? 'Stop example' : 'Hear ' + sound.example + ' for ' + sound.glyph}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void player.toggle(id, { text: sound.phones, line })}
    >
      {playing ? (
        player.loading ? (
          <LoaderCircle className="spin" />
        ) : (
          <Square fill="currentColor" />
        )
      ) : (
        <Volume2 />
      )}
    </button>
  )
}

export function SoundGuide({ text, player, line }: { text: string; player: Player; line: number }) {
  const symbols = [...new Set(text.replace(/\[\d+ms(?:@\d+ms)?\]/gi, '').replace(/\s+/g, ''))]
  const known = symbols.map((s) => bySymbol.get(s)).filter((s): s is Sound => !!s)
  if (player.error)
    return (
      <p className="sound-error danger-text" role="alert">
        {player.error}
      </p>
    )
  if (!known.length)
    return (
      <div className="sound-tip">
        {symbols.includes('g')
          ? 'Choose ɡ from Consonants for a hard g.'
          : 'Highlight sounds to hear them in your current voice. No take is saved.'}
      </div>
    )
  return (
    <div className="sound-guide" aria-label="Selected sounds">
      {known.map((s) => (
        <div key={s.symbol} title={s.hint}>
          <strong>{s.glyph}</strong>
          <Example sound={s} />
          {s.phones && <Hear sound={s} player={player} line={line} />}
        </div>
      ))}
      {known.length === 1 && <span>{known[0].hint}</span>}
    </div>
  )
}

function Keyboard({
  insert,
  player,
  line,
  selected,
}: {
  insert: (symbol: string) => void
  player: Player
  line: number
  selected: string
}) {
  const [category, setCategory] = useState(bySymbol.get(selected)?.category ?? categories[0])
  const [query, setQuery] = useState('')
  const [hint, setHint] = useState('')
  const matches = findSounds(category, query)
  return (
    <div className="sound-keyboard">
      <div className="sound-filter">
        <div className="switcher" role="group" aria-label="Sound categories">
          {categories.map((name) => (
            <button
              key={name}
              aria-pressed={!query.trim() && name === category}
              onClick={() => {
                setCategory(name)
                setQuery('')
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <label className="field sound-search">
          <Search />
          <input
            type="search"
            aria-label="Find a sound"
            placeholder="Try “sh” or “ship”"
            value={query}
            spellCheck={false}
            onChange={(e) => {
              setHint('')
              setQuery(e.target.value)
            }}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === 'Enter' && query.trim() && matches.length) {
                e.preventDefault()
                insert(matches[0].symbol)
                setQuery('')
              }
            }}
          />
        </label>
      </div>
      <div className="sound-keys" key={category + ':' + query}>
        {matches.map((s) => (
          <div
            key={s.symbol}
            className={'sound-key' + (s.symbol === selected ? ' selected' : '')}
            onPointerEnter={() => setHint(s.hint)}
            onPointerLeave={() => setHint('')}
            onFocus={() => setHint(s.hint)}
            onBlur={() => setHint('')}
          >
            <button
              className="insert-sound"
              title={s.hint}
              aria-label={'Insert ' + s.glyph + ' · ' + s.example}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(s.symbol)}
            >
              <strong>{s.glyph}</strong>
              <Example sound={s} />
            </button>
            {s.phones && <Hear sound={s} player={player} line={line} />}
          </div>
        ))}
        {!matches.length && <div className="no-sounds">No matches. Try a sound like “ee” or “ch”.</div>}
      </div>
      <div className="key-hint">
        {hint ||
          (matches.length && query.trim() ? (
            <>
              Enter inserts <strong>{matches[0].glyph}</strong>. <Volume2 /> plays the example.
            </>
          ) : (
            <>
              Choose a symbol to insert it. <Volume2 /> plays the example in your voice.
            </>
          ))}
      </div>
    </div>
  )
}

export function SoundField({
  value,
  change,
  player,
  initial,
  select,
  line,
  focus,
  apply,
}: {
  value: string
  change: (next: string) => void
  player: Player
  initial?: Selection
  select?: (range: Selection) => void
  line?: number
  focus?: boolean
  apply?: () => void
}) {
  const [limit, setLimit] = useState('')
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const range = useFieldSelection(field, initial)
  const multiline = !!initial
  const hasSelection = range.start !== range.end
  const clip = excerpt(value, range)
  if (line !== undefined) clip.line = line
  const selected = hasSelection ? clip.text : value.slice(Math.max(0, range.start - 1), range.start)
  useLayoutEffect(() => {
    select?.(range)
  }, [range, select])

  function update(el: HTMLInputElement | HTMLTextAreaElement) {
    player.stop()
    setLimit('')
    change(el.value)
  }
  function insert(symbol: string) {
    const el = field.current!
    const { start, end } = rangeOf(el)
    if (el.value.length - (end - start) + symbol.length > el.maxLength) {
      setLimit('The field is full. Select some symbols to replace them.')
      return
    }
    el.focus({ preventScroll: true })
    el.setRangeText(symbol, start === end && !symbol ? Math.max(0, start - 1) : start, end, 'end')
    update(el)
  }
  const props = {
    className: 'field phone-field',
    'aria-label': multiline ? 'Phoneme script' : 'Kokoro phonemes',
    'data-focus': focus || undefined,
    ref: (el: HTMLInputElement | HTMLTextAreaElement | null) => {
      field.current = el
    },
    spellCheck: false,
    autoCapitalize: 'off',
    autoCorrect: 'off',
    value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update(e.currentTarget),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
      if (e.altKey) {
        e.preventDefault()
        void player.toggle('selection', playable(clip))
      } else if (!multiline) apply?.()
    },
  }
  return (
    <div className="sound-field">
      <div className="sound-bar">
        <span>{multiline ? 'Phoneme script' : 'Kokoro phonemes'}</span>
        <Listen
          player={player}
          clip={clip}
          label={hasSelection ? 'Play selection' : multiline ? 'Play line' : 'Play pronunciation'}
        />
      </div>
      {multiline ? (
        <textarea {...props} rows={3} maxLength={6000} placeholder="Choose sounds below or paste phonemes…" />
      ) : (
        <input {...props} maxLength={510} placeholder="Choose sounds below…" />
      )}
      <div className="sound-edit">
        {['ˈ', 'ˌ', 'ː', ' '].map((symbol) => {
          const s = bySymbol.get(symbol)!
          return (
            <button
              className="quiet"
              key={symbol}
              title={s.hint}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(symbol)}
            >
              <strong>{s.glyph}</strong>
              {s.example}
            </button>
          )
        })}
        <button
          className="quiet"
          title="Delete selection or previous symbol"
          aria-label="Backspace"
          disabled={!range.end}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insert('')}
        >
          <Delete />
        </button>
      </div>
      {limit ? (
        <p className="danger-text" role="alert">
          {limit}
        </p>
      ) : (
        <SoundGuide player={player} text={hasSelection ? clip.text : ''} line={clip.line} />
      )}
      <Keyboard insert={insert} player={player} selected={selected} line={clip.line} />
    </div>
  )
}

export function KeyboardDialog({
  text,
  initial,
  player,
  apply,
  close,
}: {
  text: string
  initial: Selection
  player: Player
  apply: (text: string, selection: Selection) => void
  close: () => void
}) {
  const [value, change] = useState(text)
  const selection = useRef(initial)
  return (
    <Dialog title="Sound keyboard" wide close={close}>
      <SoundField
        value={value}
        change={change}
        initial={initial}
        select={(next) => {
          selection.current = next
        }}
        player={player}
        focus
      />
      <div className="actions">
        <button className="basic" onClick={close}>
          Cancel
        </button>
        <button className="primary" onClick={() => apply(value, selection.current)}>
          Done
        </button>
      </div>
    </Dialog>
  )
}
