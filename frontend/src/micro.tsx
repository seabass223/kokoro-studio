/** Standalone MCP Apps view. Every operation goes through the host, including audio reads. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useApp, type App } from '@modelcontextprotocol/ext-apps/react'
import { Check, ExternalLink, LoaderCircle, Mic2, Save, Settings2, Square } from 'lucide-react'
import { z } from 'zod'
import { Blend, Brand, Finish, StemPicker, VoicePicker } from './controls'
import { Script } from './script'
import { SaveDialog } from './voices'
import {
  asRequest,
  message,
  refId,
  voiceDraft,
  type Audition,
  type AnalyzePitch,
  type PitchTrace,
  type Catalog,
  type Draft,
  type JobStatus,
  type Preview,
  type Settings,
  type Take,
  type Voice,
} from './types'
import './studio.css'

const profile = 'dev.micro-ui/jobs'
const prefix = 'micro-ui-jobs/notifications/'
type Args = Record<string, unknown>
type ToolResult = Awaited<ReturnType<App['callServerTool']>>
interface Tools {
  statusTool: string
  resultTool: string
  cancelTool: string
  pollIntervalMs: number
}
type Handle = Tools & { jobId: string; state: 'working' }
type Missing = Tools & { state: 'input_required'; draft: Partial<Draft> }
type Artifact = { uri: string; mimeType: string; role: string; size: number }
type Result = { artifacts: Artifact[]; data: { take: Take; studioUrl: string } }
type Start = Handle | Missing
function output<T>(result: ToolResult): T {
  if (result.isError || !result.structuredContent) {
    const error = (result.structuredContent as { error?: { message?: string } } | undefined)?.error
    const part = result.content?.find((c) => c.type === 'text')
    throw new Error(error?.message ?? (part && 'text' in part ? String(part.text) : 'The tool call failed.'))
  }
  return result.structuredContent as T
}
async function call<T>(app: App, name: string, args: Args = {}): Promise<T> {
  return output<T>(await app.callServerTool({ name, arguments: args }))
}
function notify(app: App, event: string, data: object) {
  if (app.getHostCapabilities()?.experimental?.[profile]) {
    app.notification({ method: prefix + event, params: data as Args }).catch(() => {})
  }
}

function Form({ app, input, start }: { app: App; input: Missing; start: (value: Start) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [voice, setVoice] = useState<Voice | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [problem, setProblem] = useState('')
  const analyzePitch = useCallback<AnalyzePitch>(async (clip, signal) => {
    const result = await app.callServerTool({ name: 'pitch_guide', arguments: clip }, { signal })
    return output<{ trace: PitchTrace }>(result).trace
  }, [app])
  useEffect(() => {
    let live = true
    const base = input.draft ?? {}
    Promise.all([
      call<Catalog>(app, 'list_voices'),
      call<Voice>(app, 'get_voice', { voice_id: base.voice_id || 'af_heart' }),
    ])
      .then(([c, v]) => {
        if (!live) return
        setCatalog(c)
        setVoice(v)
        setDraft({
          ...voiceDraft(v),
          ...base,
          text: base.text ?? '',
          voice_id: refId(v),
          settings: { ...v.settings, ...base.settings },
        })
      })
      .catch((e) => setError(message(e)))
    return () => {
      live = false
    }
  }, [app, input])
  async function choose(id: string) {
    setError('')
    try {
      const v = await call<Voice>(app, 'get_voice', { voice_id: id })
      setVoice(v)
      setDraft((prev) => voiceDraft(v, prev ?? undefined))
    } catch (e) {
      setError(message(e))
    }
  }
  async function save(args: Args) {
    const v = await call<Voice>(app, 'save_voice', args)
    setVoice(v)
    setDraft((prev) => (prev ? { ...prev, voice_id: refId(v) } : null))
    setCatalog((prev) =>
      prev ? { ...prev, voices: [v, ...prev.voices.filter((u) => u.voice_id !== v.voice_id)] } : null,
    )
    setSaving(false)
  }
  async function submit() {
    if (!draft?.text.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      start(await call<Start>(app, 'generate_speech', asRequest(draft)))
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!advanced || !draft?.text.trim()) {
      setPreview(null)
      setProblem('')
      return
    }
    let live = true
    const { text, mode, voice_id, settings } = draft
    const timer = setTimeout(() => {
      call<Preview>(app, 'preview_speech', { text, mode, voice_id, settings })
        .then((v) => {
          if (live) {
            setPreview(v)
            setProblem('')
          }
        })
        .catch((e) => {
          if (live) {
            setPreview(null)
            setProblem(message(e))
          }
        })
    }, 550)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [app, draft, advanced])
  if (!catalog || !draft) return <p role="status">{error || 'Loading your voices…'}</p>
  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d))
  const edit = (s: Partial<Settings>) => patch({ settings: { ...draft.settings, ...s } })
  const audition: Audition = async (clip, signal) => {
    const result = await app.callServerTool({ name: 'audition_phonemes', arguments: clip }, { signal })
    if (result.isError) output(result)
    const audio = result.content?.find((c) => c.type === 'audio')
    if (!audio) throw new Error('Studio returned no preview audio.')
    return Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0)).buffer
  }
  const check = (s: Settings, text?: string) =>
    call<Preview>(app, 'preview_speech', {
      voice_id: draft.voice_id,
      settings: s,
      mode: draft.mode,
      text: text || draft.text.trim() || 'Hello.',
    })
  return (
    <div className="micro-form">
      {!advanced ? (
        <>
          <div className="micro-picker">
            <VoicePicker id={draft.voice_id} catalog={catalog} choose={choose} />
            <button className="basic" aria-label="Save voice" onClick={() => setSaving(true)}>
              <Save />
            </button>
          </div>
          <textarea
            className="field"
            aria-label="Speech script"
            rows={3}
            maxLength={6000}
            placeholder={draft.mode === 'text' ? 'Type the line to speak…' : 'Type Kokoro phonemes…'}
            value={draft.text}
            onChange={(e) => patch({ text: e.target.value })}
          />
        </>
      ) : (
        <div className="micro-controls">
          <Blend
            catalog={catalog}
            settings={draft.settings}
            edit={edit}
            voiceId={draft.voice_id}
            choose={choose}
            save={() => setSaving(true)}
            modified={false}
          />
          <Script
            draft={draft}
            patch={patch}
            catalog={catalog}
            preview={preview}
            problem={problem}
            check={check}
            audition={audition}
            analyzePitch={analyzePitch}
            compact
          />
          <Finish settings={draft.settings} edit={edit} />
        </div>
      )}
      {error && (
        <p role="alert" className="danger-text">
          {error}
        </p>
      )}
      <div className="micro-actions">
        <button className="quiet" onClick={() => setAdvanced(!advanced)}>
          <Settings2 />
          {advanced ? 'Compact' : 'Controls'}
        </button>
        <button className="primary" onClick={submit} disabled={!draft.text.trim() || busy}>
          <Mic2 />
          Generate
        </button>
      </div>
      {saving && <SaveDialog draft={draft} voice={voice} save={save} close={() => setSaving(false)} />}
    </div>
  )
}

function Player({ app, result, delivered }: { app: App; result: Result; delivered: boolean }) {
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [dry, setDry] = useState(false)
  const audio = result.artifacts.find((a) => (dry ? a.uri.endsWith('/dry.wav') : a.role === 'primary'))
  const take = result.data.take
  useEffect(() => {
    let live = true
    setSrc('')
    setError('')
    if (audio)
      app
        .readServerResource({ uri: audio.uri })
        .then((r) => {
          const file = r.contents[0]
          if (!file || !('blob' in file)) throw Error('No audio resource returned.')
          if (live) setSrc('data:audio/wav;base64,' + file.blob)
        })
        .catch((e) => {
          if (live) setError(message(e))
        })
    return () => {
      live = false
    }
  }, [app, audio])
  return (
    <div className="micro-player">
      <div className="micro-stem">
        <b>{take.title}</b>
        {take.dry_path && <StemPicker dry={dry} select={setDry} />}
      </div>
      <p>
        {take.voice_name} · {((dry && take.dry_seconds) || take.seconds).toFixed(2)} s ·{' '}
        {take.sample_rate / 1000} kHz {!dry && take.channels === 2 ? 'stereo' : 'mono'} WAV
      </p>
      {src ? (
        <audio aria-label="Generated speech" controls preload="metadata" src={src} />
      ) : (
        <p>{error || 'Loading audio…'}</p>
      )}
      <div className="micro-actions">
        <span className="with-icon">
          <Check />
          {delivered ? 'Delivered' : 'Ready'}
        </span>
        <button
          className="quiet"
          onClick={() => app.openLink({ url: result.data.studioUrl }).catch((e) => setError(message(e)))}
        >
          <ExternalLink />
          Open studio
        </button>
      </div>
      {src && error && <p role="alert">{error}</p>}
    </div>
  )
}

function Micro() {
  const [incoming, setIncoming] = useState<ToolResult | null>(null)
  const [start, setStart] = useState<Start | null>(null)
  const [status, setStatus] = useState<JobStatus | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [delivered, setDelivered] = useState('')
  const reported = useRef(new Set<string>())
  const {
    app,
    isConnected,
    error: connectionError,
  } = useApp({
    appInfo: { name: 'kokoro-speech', version: '1.2.0' },
    capabilities: {},
    autoResize: true,
    onAppCreated(instance) {
      instance.ontoolresult = (r) => setIncoming(r as ToolResult)
      instance.setNotificationHandler(
        prefix + 'delivered',
        { params: z.object({ jobId: z.string(), artifacts: z.array(z.string()).optional() }) },
        (p) => setDelivered(p.jobId),
      )
    },
  })
  const accept = useCallback(
    (next: Start, local = false) => {
      setStart(next)
      setStatus(null)
      setResult(null)
      setError('')
      if (app && local && next.state === 'working') notify(app, 'started', next)
    },
    [app],
  )
  useEffect(() => {
    if (!incoming || !isConnected) return
    try {
      accept(output<Start>(incoming))
    } catch (e) {
      setError(message(e))
    }
  }, [accept, incoming, isConnected])
  const handle = start?.state === 'working' ? start : null
  useEffect(() => {
    if (!app || !handle || !isConnected) return
    let live = true,
      timer: number,
      previous = '',
      failures = 0
    const { jobId } = handle
    const poll = async () => {
      try {
        const status = await call<JobStatus>(app, handle.statusTool, { jobId })
        if (!live) return
        setStatus(status)
        const key = JSON.stringify([status.state, status.phase, status.progress, status.message])
        if (previous !== key) {
          notify(app, 'status', status)
          previous = key
        }
        if (status.state === 'working') {
          failures = 0
          timer = window.setTimeout(poll, Math.max(status.pollIntervalMs, handle.pollIntervalMs))
          return
        }
        const completed =
          status.state === 'completed' ? await call<Result>(app, handle.resultTool, { jobId }) : null
        if (!live) return
        setResult(completed)
        if (!reported.current.has(jobId)) {
          reported.current.add(jobId)
          notify(app, 'completed', {
            jobId,
            state: status.state,
            ...(completed ? { result: completed } : {}),
            ...(status.error ? { error: status.error } : {}),
          })
          const primary = completed?.artifacts.find((a) => a.role === 'primary')
          const text = primary
            ? 'Kokoro speech ready · ' + primary.uri
            : 'Speech ' + status.state + ' · ' + status.message
          app.updateModelContext({ content: [{ type: 'text', text }] }).catch(() => {})
        }
      } catch (e) {
        if (!live) return
        if (++failures >= 4) {
          setError(message(e))
          return
        }
        timer = window.setTimeout(poll, Math.min(handle.pollIntervalMs * 2 ** failures, 10000))
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [app, handle, isConnected])
  async function cancel() {
    if (!app || !handle) return
    try {
      await call(app, handle.cancelTool, { jobId: handle.jobId })
    } catch (e) {
      setError(message(e))
    }
  }
  const problem = connectionError?.message || error
  return (
    <main className="micro-view">
      <Brand />
      {problem ? (
        <p className="danger-text" role="alert">
          {problem}
        </p>
      ) : !app || !isConnected || !start ? (
        <p className="with-icon">
          <LoaderCircle className="spin" />
          Connecting…
        </p>
      ) : start.state === 'input_required' ? (
        <Form input={start} app={app} start={(s) => accept(s, true)} />
      ) : result ? (
        <Player app={app} result={result} delivered={delivered === handle?.jobId} />
      ) : (
        <div className="micro-state">
          {status?.data && (
            <b>
              {status.data.voice_name} · {status.data.title}
            </b>
          )}
          <p role="status">{status?.message || 'Checking the render queue…'}</p>
          {(!status || status.state === 'working') && (
            <>
              <progress max={1} value={status?.progress ?? 0} />
              <div className="micro-actions">
                <code>{Math.round(100 * (status?.progress ?? 0))}%</code>
                <button className="quiet" onClick={cancel}>
                  <Square />
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Micro />)
