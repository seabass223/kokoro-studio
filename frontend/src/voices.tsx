import { useState } from 'react'
import {
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Check,
  CloudDownload,
  Copy,
  Download,
  FileJson,
  Layers3,
  Plug,
  Save,
  Search,
  Upload,
} from 'lucide-react'
import { message, percent, refId, slug, type Catalog, type Draft, type StudioInfo, type Voice } from './types'
import { Dialog } from './dialog'
import { RatioBar, Toggle } from './controls'

export function SaveDialog({
  draft,
  voice,
  save,
  close,
  importing = false,
}: {
  draft: Draft
  voice: Voice | null
  save: (data: Record<string, unknown>) => Promise<void>
  close: () => void
  importing?: boolean
}) {
  const current = voice && !voice.builtin && !importing ? voice : null
  const [fork, setFork] = useState(!current)
  const [id, setId] = useState(importing ? (voice?.voice_id ?? '') : (current?.voice_id ?? ''))
  const [name, setName] = useState(importing ? (voice?.name ?? '') : (current?.name ?? ''))
  const [sample, setSample] = useState(!!draft.text.trim())
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const actualId = fork ? id || slug(name) : current?.voice_id
  async function commit() {
    setBusy(true)
    try {
      await save({
        voice_id: actualId,
        name: name.trim() || actualId,
        settings: draft.settings,
        mode: draft.mode,
        sample_text: sample && draft.text.trim() ? draft.text.trim() : null,
        ...(!fork ? { expected_version: current?.version } : {}),
      })
    } catch (e) {
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={importing ? 'Import voice' : 'Save voice'} close={close}>
      <div className="form-body">
        {current && (
          <div className="switcher pair">
            <button
              aria-pressed={!fork}
              onClick={() => {
                setFork(false)
                setName(current.name)
              }}
            >
              New revision
            </button>
            <button
              aria-pressed={fork}
              onClick={() => {
                setFork(true)
                setId('')
                setName('')
              }}
            >
              Save as new
            </button>
          </div>
        )}
        <label>
          Display name
          <input
            className="field"
            value={name}
            maxLength={100}
            data-focus
            onChange={(e) => setName(e.target.value)}
            placeholder="Voice name"
          />
        </label>
        <label>
          Voice ID
          <input
            className="field mono"
            disabled={!fork}
            value={fork ? id : current?.voice_id}
            onChange={(e) => setId(e.target.value.toLowerCase())}
            maxLength={64}
            placeholder={slug(name) || 'e.g. sky-guide'}
          />
        </label>
        <p>
          {fork
            ? 'Use this ID in the studio or in MCP. Keep it to letters, digits, hyphens and underscores.'
            : 'This creates a new revision. The previous voice stays available as ' + refId(current!) + '.'}
        </p>
        <RatioBar weights={draft.settings.blend} />
        {draft.text.trim() && (
          <Toggle label="Include current script as a sample" on={sample} update={setSample} />
        )}
        <p>Includes the mix, delivery, pronunciations, pitch edits, pauses and finishing settings.</p>
        {problem && (
          <p className="danger-text" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          <button className="basic" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !actualId} onClick={commit}>
            <Save />
            {fork ? 'Save voice' : 'Save revision'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

function exportVoice(v: Voice) {
  const { voice_id, name, settings, mode, sample_text } = v
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify({ voice_id, name, settings, mode, sample_text }, null, 2)], {
      type: 'application/json',
    }),
  )
  link.download = refId(v) + '.voice.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
}

export function Voices({
  info,
  choose,
  load,
}: {
  info: StudioInfo
  choose: (id: string, sample?: boolean) => void
  load: (file: File) => void
}) {
  const [search, setSearch] = useState('')
  const [lang, setLang] = useState('')
  const [cached, setCached] = useState(false)
  const matches = (...values: string[]) =>
    values.join(' ').toLowerCase().includes(search.trim().toLowerCase())
  const saved = info.voices.filter(
    (v) => matches(v.voice_id, v.name) && (!lang || v.settings.language === lang),
  )
  const presets = info.base_voices.filter(
    (v) =>
      matches(v.name, v.id, info.languages[v.language]) &&
      (!lang || v.language === lang) &&
      (!cached || v.cached),
  )
  return (
    <section className="panel page-view">
      <div className="panel-head">
        <h2>
          <AudioLines />
          Voices
        </h2>
        <label className="basic import">
          <Upload />
          Import voice
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) load(f)
              e.target.value = ''
            }}
          />
        </label>
      </div>
      <div className="search-row">
        <label className="field search">
          <Search />
          <input
            placeholder="Search by name or ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          aria-label="Filter language"
          className="field"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
        >
          <option value="">All languages</option>
          {Object.entries(info.languages).map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
        <Toggle label="Cached presets only" on={cached} update={setCached} />
      </div>
      <h3>
        Saved voices <span>{saved.length}</span>
      </h3>
      <div className="voice-cards">
        {saved.map((v) => (
          <div className="voice-card" key={v.voice_id}>
            <div>
              <span className="avatar">
                <Layers3 />
              </span>
              <div>
                <b>{v.name}</b>
                <code>{refId(v)}</code>
              </div>
              <button
                className="icon-btn"
                title="Export voice JSON"
                aria-label={'Export ' + v.name}
                onClick={() => exportVoice(v)}
              >
                <Download />
              </button>
            </div>
            <RatioBar weights={v.settings.blend} />
            <div className="card-mix">
              {Object.keys(v.settings.blend)
                .map((id) => id.slice(3))
                .join(' · ')}
            </div>
            <div className="actions">
              {v.sample_text && (
                <button
                  className="quiet"
                  title="Replace the script with this voice’s sample"
                  onClick={() => choose(refId(v), true)}
                >
                  <FileJson />
                  Load sample
                </button>
              )}
              <button className="basic" onClick={() => choose(refId(v))}>
                Use voice
                <ArrowUpRight />
              </button>
            </div>
          </div>
        ))}
      </div>
      <h3>
        Base presets <span>{presets.length}</span>
      </h3>
      <div className="preset-grid">
        {presets.map((v) => (
          <button className="preset" key={v.id} onClick={() => choose(v.id)}>
            <span>
              <b>{v.name}</b>
              <code>{v.id}</code>
            </span>
            <small>{info.languages[v.language]}</small>
            {v.cached ? <Check size={16} /> : <CloudDownload size={16} />}
          </button>
        ))}
      </div>
      <p className="subtle">Presets marked with a cloud download to the shared model cache on first use.</p>
    </section>
  )
}

export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied('Copied')
    } catch {
      setCopied('Select the text to copy it')
    }
    setTimeout(() => setCopied(''), 2200)
  }
  return (
    <div className="copy">
      <pre>{value}</pre>
      <button className="basic" onClick={copy}>
        {copied ? <Check /> : <Copy />}
        {copied || 'Copy'}
      </button>
    </div>
  )
}

export function Connect({ info, close }: { info: StudioInfo; close: () => void }) {
  const config = JSON.stringify({ mcpServers: { kokoro: info.stdio } }, null, 2)
  return (
    <Dialog title="MCP connection" close={close} wide>
      <div className="form-body">
        <p className="with-icon">
          <Plug />
          {info.mcp_ui ? 'MCP Apps view available' : 'Build the embedded view with npm run build'}
        </p>
        <label>
          Streamable HTTP
          <CopyValue value={info.mcp_url} />
        </label>
        <label>
          Stdio configuration
          <CopyValue value={config} />
        </label>
        <p>
          Both transports share the same voices and render queue. Call <code>generate_speech</code> with no
          text in an MCP Apps host to open the form.
        </p>
        <label>
          Example tool arguments
          <CopyValue value={JSON.stringify({ voice_id: 'reader', text: 'The sun is rising.' }, null, 2)} />
        </label>
        <p>Library location</p>
        <code>{info.library}</code>
      </div>
    </Dialog>
  )
}

export function Guide({
  close,
  settings,
  catalog,
}: {
  close: () => void
  settings: Draft['settings']
  catalog: Catalog
}) {
  return (
    <Dialog title="Studio guide" close={close} wide>
      <div className="form-body guide">
        <h3>
          <BookOpen />
          Voice ID
        </h3>
        <p>
          Type a saved ID such as <code>reader</code> and press Enter. Add <code>@1</code> for a specific
          revision. Switching voices keeps your script. To load an example, open Voices and choose Load
          sample.
        </p>
        <h3>Ratios and delivery</h3>
        <p>
          Enter relative weights. Kokoro combines the style vectors before speaking each line. All lines sets
          one speed and clears sentence overrides. Edit a sentence speed for a finer adjustment.
        </p>
        <h3>Pronunciation and pauses</h3>
        <p>
          Select a word in the script, then choose Pronounce or Add pause. For one-off changes, type{' '}
          <code>[I’d](/Id/)</code> or <code>wait[180ms]</code>. Saved word cues apply only to matching text.
          Line gaps and pauses add silence. More settings lets you specify whether to time them before or
          after varispeed. Lead and tail are always in output milliseconds.
        </p>
        <p>
          Text uses {catalog.languages[settings.language]} pronunciation. Phonemes mode takes Kokoro symbols
          directly, one line per pass. Use it for Japanese or Mandarin.
        </p>
        <h3>Sound keyboard</h3>
        <p>
          Open Pronounce and use From spelling to get a starting point, or choose Sound keyboard in Phonemes
          mode. Search for “sh” or “ship”. The speaker plays the example. Choose <code>ʃ</code> to insert it
          or replace the selected sounds. In <code>ʃˈɪp</code>, replace <code>ʃ</code> with <code>ʧ</code> to
          change “ship” to “chip”.
        </p>
        <p>
          Highlight text or phonemes and choose Play selection. You can also select words in Preview phonemes.
          Listening uses your current mix without saving a take. Try up to 510 symbols at a time.
        </p>
        <h3>Pitch editor</h3>
        <p>
          Highlight “moon” in Text or <code>mˈun</code> in Phonemes and choose Pitch. Try Question for a
          rising finish. Choose a sound to narrow the edit, or Shift-click a second sound to extend it.
          Drag a point or use the arrow keys. Zero is the starting pitch. Strength blends the target with
          the voice’s natural pitch. A green dot marks an edited word.
        </p>
        <p>
          Compare Play original and Play edit in context. Apply pitch underlines the edited word or sounds
          in Script. Play line follows the cursor. Use the play button beside a word to hear its edited line
          from anywhere in the script. Click its curve to adjust the pitch.
        </p>
        <p>
          Reset word or Reset all restores natural pitch. Save the voice to reuse edits on matching words.
        </p>
        <h3>Finishing</h3>
        <p>
          Varispeed changes speed and pitch after synthesis. This mix is set to {percent(settings.varispeed)}.
          Drag a knob vertically, hold Shift for finer steps, or type a number. Double-click a knob to reset
          it. Normalize targets −0.63 dBFS before gain. Room saves a stereo mix and a dry mono WAV without the
          room or final gain. Both include the voice processing.
        </p>
        <h3>Shortcuts</h3>
        <p>
          <kbd>Alt Enter</kbd> Listen in the editor · <kbd>Ctrl Enter</kbd> Generate · <kbd>Ctrl S</kbd> Save
          voice · <kbd>Esc</kbd> Close dialog
        </p>
      </div>
    </Dialog>
  )
}
