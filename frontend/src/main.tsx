import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AudioLines,
  BookOpen,
  Cable,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  FolderOpen,
  ListMusic,
  LoaderCircle,
  Mic2,
  PencilLine,
  Sparkles,
  X,
} from 'lucide-react'
import { api } from './api'
import { Blend, Brand, Finish } from './controls'
import { LibraryView, Progress, Queue, TakeDialog, Transport } from './library'
import { Script, TakeInfo } from './script'
import { Connect, Guide, SaveDialog, Voices } from './voices'
import { fromRecipe, message, refId, voiceDraft } from './types'
import type {
  Draft,
  JobStatus,
  Preview,
  Recipe,
  SessionState,
  Settings,
  StudioInfo,
  Take,
  Voice,
} from './types'
import './studio.css'

type Page = 'Generate' | 'Voices' | 'Library'
type Popup =
  | 'save'
  | 'connect'
  | 'help'
  | 'details'
  | 'queue'
  | { id: string }
  | { import: Voice }
  | { fromTake: { id: string; draft: Draft } }
const pages = [
  { name: 'Generate', icon: Sparkles },
  { name: 'Voices', icon: AudioLines },
  { name: 'Library', icon: FolderOpen },
] as const
const emptyState: SessionState = { latest: null, loaded: false, jobs: [] }

function App() {
  const [info, setInfo] = useState<StudioInfo | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [voice, setVoice] = useState<Voice | null>(null)
  const [page, setPage] = useState<Page>('Generate')
  const [popup, setPopup] = useState<Popup | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [problem, setProblem] = useState('')
  const [session, setSession] = useState<SessionState>(emptyState)
  const [online, setOnline] = useState(true)
  const [playing, setPlaying] = useState(0)
  const [take, setTake] = useState<Take | null>(null)
  const [recipe, setRecipe] = useState<Recipe | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ msg: string; error: boolean } | null>(null)
  const pending = useRef(new Set<string>())
  const latestChoice = useRef(0)
  const selectedId = useRef('')
  const firstLoad = useRef(true)
  const undo = useRef<{ draft: Draft; voice: Voice | null } | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const body = useRef<HTMLElement>(null)
  const renderButton = useRef<HTMLButtonElement>(null)
  const notify = useCallback((msg: string) => setToast({ msg, error: false }), [])
  const fail = useCallback((e: unknown) => setToast({ msg: message(e), error: true }), [])
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), toast.error ? 8000 : 3500)
    return () => clearTimeout(id)
  }, [toast])

  const selectTake = useCallback(async (id: string, play = false) => {
    selectedId.current = id
    const [item, meta] = await Promise.all([api.take(id), api.recipe(id)])
    if (selectedId.current !== id) return
    setTake(item)
    setRecipe(meta)
    if (play) setPlaying((v) => v + 1)
  }, [])
  const refresh = useCallback(async () => {
    const data = await api.info()
    setInfo(data)
    if (firstLoad.current) {
      const initial = data.voices.find((v) => v.voice_id === 'reader') ?? data.voices[0]
      const base = initial ?? (await api.voice('af_heart'))
      setVoice(base)
      setDraft(voiceDraft(base))
      firstLoad.current = false
    }
  }, [])
  useEffect(() => {
    const update = () => {
      refresh().catch(fail)
    }
    update()
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [refresh, fail])

  useEffect(() => {
    let live = true,
      timer: number
    let lastSeen: string | null = null
    async function poll() {
      let delay = 1500
      try {
        const data = await api.state()
        if (!live) return
        setOnline(true)
        setSession(data)
        if (data.jobs.length || pending.current.size) delay = 500
        for (const id of pending.current) {
          if (data.jobs.some((j) => j.jobId === id)) continue
          let job: JobStatus
          try {
            job = await api.job(id)
          } catch (e) {
            pending.current.delete(id)
            fail(e)
            continue
          }
          if (!live) return
          if (job.state === 'working') continue
          pending.current.delete(id)
          if (job.state === 'completed') {
            await selectTake(id)
            notify(job.message)
          } else if (job.state === 'failed') fail(job.message)
          else notify(job.message)
        }
        if (data.latest && lastSeen !== data.latest) {
          lastSeen = data.latest
          if (!selectedId.current) selectTake(data.latest).catch(fail)
          refresh().catch(fail)
        }
      } catch {
        if (live) setOnline(false)
        delay = 3000
      } finally {
        if (live) timer = window.setTimeout(poll, delay)
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [fail, notify, refresh, selectTake])

  useEffect(() => {
    const stop = new AbortController()
    setProblem('')
    if (!draft?.text.trim()) {
      setPreview(null)
      return
    }
    const timer = window.setTimeout(async () => {
      try {
        const data = await api.preview(draft, stop.signal)
        if (!stop.signal.aborted) setPreview(data)
      } catch (e) {
        if (!stop.signal.aborted) {
          setPreview(null)
          setProblem(message(e))
        }
      }
    }, 250)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [draft])

  function navigate(next: Page) {
    setPage(next)
    body.current?.scrollTo(0, 0)
  }
  function remember() {
    if (draft) {
      undo.current = { draft, voice }
      setCanUndo(true)
    }
  }
  function patch(p: Partial<Draft>) {
    if (p.mode && p.text !== undefined) remember()
    setDraft((d) => (d ? { ...d, ...p } : null))
  }
  function edit(changes: Partial<Settings>) {
    setDraft((d) => (d ? { ...d, settings: { ...d.settings, ...changes } } : null))
  }
  async function choose(id: string, sample = false) {
    const token = ++latestChoice.current
    try {
      const next = await api.voice(id)
      if (latestChoice.current !== token) return
      remember()
      setVoice(next)
      setDraft((prev) => voiceDraft(next, sample ? undefined : (prev ?? undefined)))
      navigate('Generate')
    } catch (e) {
      fail(e)
    }
  }
  async function save(data: Record<string, unknown>) {
    const next = await api.save(
      fromTake && data.sample_text
        ? {
            voice_id: data.voice_id,
            name: data.name,
            from_take_id: fromTake.id,
          }
        : data,
    )
    setVoice(next)
    if (fromTake) {
      remember()
      setDraft(voiceDraft(next, fromTake.draft))
      navigate('Generate')
    } else if (popup && typeof popup === 'object' && 'import' in popup) {
      remember()
      setDraft(voiceDraft(next))
      navigate('Generate')
    } else patch({ voice_id: refId(next) })
    setPopup(null)
    notify('Saved ' + refId(next))
    refresh().catch(fail)
  }
  async function importVoice(file: File) {
    try {
      if (file.size > 1_000_000) throw Error('Voice JSON must be under 1 MB.')
      const data = JSON.parse(await file.text())
      if (!data?.settings?.blend || typeof data.voice_id !== 'string')
        throw Error('Select an exported voice JSON file.')
      const mode = data.mode ?? 'text'
      const checked = await api.preview({
        voice_id: '',
        settings: data.settings,
        mode,
        text: data.sample_text || (mode === 'text' ? 'Hello.' : 'həlˈO.'),
        project: '',
        title: '',
      })
      setPopup({
        import: {
          ...data,
          name: String(data.name || data.voice_id),
          settings: checked.request.settings,
          sample_text: data.sample_text || '',
          mode,
          version: null,
          builtin: false,
        },
      })
    } catch (e) {
      fail(e)
    }
  }
  async function generate(replay?: string) {
    if (busy || !draft) return
    if (!replay && !draft.text.trim()) {
      fail('Enter a script first.')
      return
    }
    setBusy(true)
    try {
      const { jobId } = replay ? await api.replay(replay) : await api.generate(draft)
      pending.current.add(jobId)
      const job = await api.job(jobId)
      setSession((value) =>
        value.jobs.some((j) => j.jobId === jobId) ? value : { ...value, jobs: [...value.jobs, job] },
      )
      setPopup(null)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  async function load(id: string) {
    try {
      const r = await api.recipe(id)
      const next = fromRecipe(r)
      const saved = next.voice_id ? await api.voice(next.voice_id).catch(() => null) : null
      remember()
      setVoice(saved)
      setDraft(next)
      setPopup(null)
      navigate('Generate')
      await selectTake(id)
      notify('Loaded the saved script and settings')
    } catch (e) {
      fail(e)
    }
  }
  const cancel = (id: string) => {
    api.cancel(id).catch(fail)
  }
  const inspect = (id: string) => setPopup({ id })
  const replay = (id: string) => void generate(id)
  const current = session.jobs[0]
  const disabled = busy || !online || !draft?.text.trim() || !!problem
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (popup || document.querySelector('dialog[open]') || !draft || !(e.ctrlKey || e.metaKey)) return
      if (e.key === 'Enter') {
        e.preventDefault()
        // Let a focused numeric field commit on blur before rendering the new values.
        if (e.target instanceof HTMLInputElement) e.target.blur()
        requestAnimationFrame(() => renderButton.current?.click())
      }
      if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        setPopup('save')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  if (!info || !draft)
    return (
      <div className="startup">
        <Brand />
        {toast || !online ? (
          <>
            <p>{toast?.msg || 'Cannot reach the studio.'}</p>
            <button className="basic" onClick={() => refresh().catch(fail)}>
              Reconnect
            </button>
          </>
        ) : (
          <LoaderCircle className="spin" />
        )}
      </div>
    )
  const modified =
    JSON.stringify(draft.settings) !== JSON.stringify(voice?.settings) || draft.mode !== voice?.mode
  const imported = popup && typeof popup === 'object' && 'import' in popup ? popup.import : null
  const fromTake = popup && typeof popup === 'object' && 'fromTake' in popup ? popup.fromTake : null
  const check = (s: Settings, text?: string) =>
    api.preview({ ...draft, settings: s, text: text || draft.text.trim() || 'Hello.' })
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <span className="divider" />
        <span className="model">Kokoro-82M</span>
        <div className="top-actions">
          <div
            className={'engine ' + (!online ? 'offline' : '')}
            title={
              session.loaded
                ? 'Model loaded'
                : info.cached
                  ? 'Cached locally'
                  : 'Model downloads on first render'
            }
          >
            <i />
            {online ? 'Local engine' : 'Offline'}
            {online && <code>CPU</code>}
          </div>
          <button className="basic connect" onClick={() => setPopup('connect')}>
            <Cable />
            MCP
          </button>
          <button
            className="icon-btn"
            onClick={() => setPopup('help')}
            aria-label="Studio guide"
            title="Studio guide"
          >
            <CircleHelp />
          </button>
        </div>
      </header>
      <div className="workspace">
        <aside className="panel rail">
          <nav>
            {pages.map(({ name, icon: Icon }) => (
              <button
                key={name}
                className="nav"
                aria-current={page === name ? 'page' : undefined}
                title={name}
                onClick={() => navigate(name)}
              >
                <Icon />
                <span>{name}</span>
              </button>
            ))}
          </nav>
          <div className="saved-rail">
            <h3>Saved voices</h3>
            {info.voices.map((v) => (
              <button
                key={v.voice_id}
                className="rail-voice"
                aria-pressed={draft.voice_id.split('@')[0] === v.voice_id}
                title={'Use ' + refId(v)}
                onClick={() => choose(v.voice_id)}
              >
                <span className="initial">{v.name.charAt(0).toUpperCase()}</span>
                <span>{v.name}</span>
              </button>
            ))}
          </div>
          <div className="rail-bottom">
            <button onClick={() => setPopup('queue')} title="Render queue">
              <ListMusic />
              <span>Queue</span>
              <b>{session.jobs.length}</b>
            </button>
            <button onClick={() => setPopup('help')} title="Studio guide">
              <BookOpen />
              <span>Guide</span>
            </button>
          </div>
        </aside>
        <main ref={body}>
          {page === 'Generate' ? (
            <div className="generate-view">
              <div className="rack left-rack">
                <Script
                  draft={draft}
                  patch={patch}
                  catalog={info}
                  preview={preview}
                  problem={problem}
                  check={check}
                  audition={api.audition}
                  analyzePitch={api.analyzePitch}
                />
              </div>
              <div className="rack right-rack">
                <Blend
                  catalog={info}
                  settings={draft.settings}
                  edit={edit}
                  voiceId={draft.voice_id}
                  choose={choose}
                  save={() => setPopup('save')}
                  modified={modified}
                />
                <Finish settings={draft.settings} edit={edit} />
              </div>
            </div>
          ) : page === 'Voices' ? (
            <Voices info={info} choose={choose} load={importVoice} />
          ) : (
            <LibraryView
              latest={session.latest}
              selected={take?.id}
              listen={(id) => selectTake(id, true).catch(fail)}
              load={load}
              replay={replay}
              inspect={inspect}
            />
          )}
        </main>
        <div className="panel dock">
          <Transport
            take={take}
            recipe={recipe}
            playing={playing}
            listen={() => navigate('Library')}
            inspect={() => take && inspect(take.id)}
            problem={fail}
          />
          <div className="render-actions">
            <button
              className="basic title-btn"
              title={draft.title || 'Take name and project'}
              aria-label="Take name and project"
              onClick={() => setPopup('details')}
            >
              <PencilLine />
            </button>
            <button
              ref={renderButton}
              className="primary generate"
              title={problem || 'Generate speech (Ctrl + Enter)'}
              onClick={() => void generate()}
              disabled={disabled}
            >
              {busy ? <LoaderCircle className="spin" /> : <Mic2 />}
              {current ? 'Add to queue' : 'Generate'}
              {!current && <kbd>Ctrl ↵</kbd>}
            </button>
          </div>
        </div>
      </div>
      <footer>
        <span className="technical">
          <AudioLines />
          {draft.settings.output_hz / 1000} kHz
          <i />
          {draft.settings.room ? 'Stereo + mono' : 'Mono'}
          <i />
          WAV 16-bit
        </span>
        {canUndo && (
          <button
            className="link undo"
            onClick={() => {
              if (undo.current) {
                setDraft(undo.current.draft)
                setVoice(undo.current.voice)
                setCanUndo(false)
                navigate('Generate')
              }
            }}
          >
            Restore previous draft
          </button>
        )}
        {current ? (
          <Progress job={current} cancel={() => cancel(current.jobId)} />
        ) : (
          <span className="status">
            <i />
            {online ? 'Ready' : 'Disconnected'}
          </span>
        )}
        <button className="queue-link" title="View render queue" onClick={() => setPopup('queue')}>
          <ListMusic />
          {session.jobs.length} queued
        </button>
      </footer>
      {toast && (
        <div className={'toast ' + (toast.error ? 'error' : '')} role={toast.error ? 'alert' : 'status'}>
          {toast.error ? <CircleAlert /> : <CheckCircle2 />}
          {toast.msg}
          <button className="icon-btn" aria-label="Dismiss" onClick={() => setToast(null)}>
            <X />
          </button>
        </div>
      )}
      {(popup === 'save' || imported || fromTake) && (
        <SaveDialog
          draft={fromTake?.draft ?? (imported ? voiceDraft(imported) : draft)}
          voice={fromTake ? null : (imported ?? voice)}
          importing={!!imported}
          close={() => setPopup(fromTake ? { id: fromTake.id } : null)}
          save={save}
        />
      )}
      {popup === 'queue' && <Queue jobs={session.jobs} cancel={cancel} close={() => setPopup(null)} />}
      {popup === 'details' && <TakeInfo draft={draft} patch={patch} close={() => setPopup(null)} />}
      {popup === 'connect' && <Connect info={info} close={() => setPopup(null)} />}
      {popup === 'help' && <Guide catalog={info} settings={draft.settings} close={() => setPopup(null)} />}
      {popup && typeof popup === 'object' && 'id' in popup && (
        <TakeDialog
          id={popup.id}
          close={() => setPopup(null)}
          load={load}
          replay={replay}
          saveVoice={(r) => setPopup({ fromTake: { id: popup.id, draft: fromRecipe(r) } })}
        />
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
