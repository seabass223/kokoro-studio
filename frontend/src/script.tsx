import { useRef, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  Clock3,
  Eye,
  FileText,
  Languages,
  ListMusic,
  Pencil,
  Plus,
  Settings2,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import {
  message,
  percent,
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

type Cue = { kind: 'pronunciation' | 'pause'; word: string; occurrence?: number; index?: number }
type Tab = 'Timing' | 'Pronunciations' | 'Pauses'
type OptionDialog = 'options' | 'preview' | Cue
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
}: {
  cue: Cue
  settings: Settings
  edit: Edit
  close: () => void
  check: (settings: Settings) => Promise<unknown>
}) {
  const [word, setWord] = useState(cue.word)
  const pronunciation = cue.kind === 'pronunciation'
  const current = cue.index === undefined ? undefined : settings.pauses[cue.index]
  const [phones, setPhones] = useState(settings.pronunciations[cue.word] ?? '')
  const [ms, setMs] = useState(current?.ms ?? 180)
  const [count, setCount] = useState(current?.occurrence ?? cue.occurrence ?? 1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  function insert(value: string) {
    const field = input.current!
    const start = field.selectionStart ?? phones.length
    setPhones(phones.slice(0, start) + value + phones.slice(field.selectionEnd ?? start))
    requestAnimationFrame(() => {
      field.focus()
      field.setSelectionRange(start + value.length, start + value.length)
    })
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
    <Dialog title={pronunciation ? 'Pronunciation' : 'Pause after a word'} close={close}>
      <div className="form-body">
        <label>
          Word or phrase
          <input
            className="field"
            data-focus={!word ? true : undefined}
            value={word}
            maxLength={100}
            placeholder={pronunciation ? "I'd" : 'does'}
            onChange={(e) => setWord(e.target.value)}
          />
        </label>
        {pronunciation ? (
          <>
            <label>
              Kokoro phonemes
              <input
                className="field mono phone-field"
                ref={input}
                data-focus={word ? true : undefined}
                value={phones}
                placeholder="Id"
                maxLength={510}
                spellCheck={false}
                onChange={(e) => setPhones(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && word && phones && !busy) void apply()
                }}
              />
            </label>
            <div className="symbol-grid">
              {[...'ˈˌːəɚɜɹɡɑæɛɪʊɔʌðθʃʒʧʤŋAIOQWYT'].map((c) => (
                <button className="basic" key={c} onClick={() => insert(c)}>
                  {c}
                </button>
              ))}
            </div>
            <p>
              Put <code>ˈ</code> before a stressed sound and <code>ˌ</code> before secondary stress. Use{' '}
              <code>Id</code> for “I’d” and <code>tə</code> for a soft “to”.
            </p>
          </>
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

function PreviewPanel({ plan, error }: { plan?: Plan; error: string }) {
  return (
    <div className="plan">
      {error ? (
        <p role="alert" className="danger-text">
          {error}
        </p>
      ) : !plan ? (
        <p>Preparing phonemes…</p>
      ) : (
        <>
          {plan.chunks.map((c, i) => (
            <div className="pass" key={i}>
              <b>
                Pass {i + 1} · {percent(c.speed)} · {c.phonemes.length} symbols
              </b>
              <p>{c.text}</p>
              <div className="phone-line">
                {Array.from(c.phonemes).map((ch, k) => {
                  const mark = c.pauses.find((m) => m.position === k + 1)
                  return (
                    <span key={k}>
                      {ch}
                      {mark && <small>+{mark.ms} ms</small>}
                    </span>
                  )
                })}
              </div>
            </div>
          ))}
          {plan.warnings.map((w, i) => (
            <p className="warning" key={i}>
              {w}
            </p>
          ))}
        </>
      )}
    </div>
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
  compact = false,
}: {
  draft: Draft
  patch: (p: Partial<Draft>) => void
  catalog: Catalog
  preview: Preview | null
  problem: string
  check: (s: Settings) => Promise<unknown>
  compact?: boolean
}) {
  const [tab, setTab] = useState<Tab>('Timing')
  const [dialog, setDialog] = useState<OptionDialog | null>(null)
  const textArea = useRef<HTMLTextAreaElement>(null)
  const s = draft.settings
  const edit: Edit = (changes) => patch({ settings: { ...s, ...changes } })
  const raw = draft.mode === 'phonemes'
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
          <textarea
            aria-label="Speech script"
            ref={textArea}
            maxLength={6000}
            spellCheck={!raw}
            value={draft.text}
            onChange={(e) => patch({ text: e.target.value })}
            className={raw ? 'raw' : ''}
            placeholder={
              raw ? 'Enter Kokoro phonemes, one line per pass…' : 'Type or paste the lines you want to hear…'
            }
          />
          <span>{draft.text.length.toLocaleString()} / 6,000</span>
        </div>
        <div className="script-tools">
          {!raw && (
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
        <Dialog title="Phoneme preview" wide close={() => setDialog(null)}>
          <PreviewPanel plan={preview?.plan} error={problem} />
          <div className="actions">
            <button className="basic" onClick={() => setDialog(null)}>
              Close
            </button>
            {!raw && preview && preview.phoneme_script.length > 6000 && (
              <p>Split your script to edit more than 6,000 phoneme symbols.</p>
            )}
            {!raw && (
              <button
                disabled={
                  !preview ||
                  !!problem ||
                  preview.phoneme_script.length > 6000 ||
                  draft.text.trim() !== preview.request.text
                }
                className="primary"
                onClick={() => {
                  if (!preview) return
                  patch({ text: preview.phoneme_script, mode: 'phonemes' })
                  setTab('Timing')
                  setDialog(null)
                }}
              >
                <AudioLines />
                Edit as phonemes
              </button>
            )}
          </div>
        </Dialog>
      )}
      {dialog && typeof dialog === 'object' && (
        <CueEditor cue={dialog} settings={s} edit={edit} check={check} close={() => setDialog(null)} />
      )}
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
