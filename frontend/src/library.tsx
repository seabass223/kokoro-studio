import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Download,
  FileJson,
  FolderOpen,
  Info,
  ListMusic,
  LoaderCircle,
  Pause,
  Play,
  Repeat2,
  Save,
  Search,
  Square,
  X,
} from 'lucide-react'
import { api, file } from './api'
import { clock, message, percent, type JobStatus, type Recipe, type Take } from './types'
import { CopyValue } from './voices'
import { Dialog } from './dialog'
import { StemPicker } from './controls'

export function LibraryView({
  latest,
  selected,
  listen,
  load,
  replay,
  inspect,
}: {
  latest: string | null
  selected: string | undefined
  listen: (id: string) => void
  load: (id: string) => void
  replay: (id: string) => void
  inspect: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Take[]>([])
  const [more, setMore] = useState(false)
  const [problem, setProblem] = useState('')
  const [limit, setLimit] = useState(30)
  useEffect(() => {
    let live = true
    const timer = setTimeout(async () => {
      try {
        const rows = await Promise.all(Array.from({ length: limit / 30 }, (_, i) => api.takes(query, i * 30)))
        if (!live) return
        setItems(rows.flat())
        setMore(rows.at(-1)?.length === 30)
        setProblem('')
      } catch (e) {
        if (live) setProblem(message(e))
      }
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, limit, latest])
  return (
    <section className="panel page-view library">
      <div className="panel-head">
        <h2>
          <FolderOpen />
          Take library
        </h2>
        <label className="field search">
          <Search />
          <input
            placeholder="Search takes, voices or projects"
            maxLength={300}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(30)
            }}
          />
        </label>
      </div>
      {problem && <p className="danger-text">{problem}</p>}
      {!items.length && !problem && (
        <div className="empty-line">{query ? 'No matching takes.' : 'Generated takes will appear here.'}</div>
      )}
      {items.map((t) => (
        <div key={t.id} className={'take-row' + (t.id === selected ? ' selected' : '')}>
          <button className="listen" aria-label={'Play ' + t.title} onClick={() => listen(t.id)}>
            <Play size={15} fill="currentColor" />
          </button>
          <div className="take-title">
            <b title={t.text}>{t.title}</b>
            <small>
              {t.voice_name}
              {t.version ? ' v' + t.version : ''} · {t.project ? t.project + ' · ' : ''}
              {t.source === 'mcp' ? 'MCP' : 'Studio'} · {new Date(t.created_at).toLocaleString()}
            </small>
          </div>
          <span className="mono">{t.seconds.toFixed(2)} s</span>
          <div className="row-tools">
            <button
              className="basic"
              title="Load script and settings into the editor"
              onClick={() => load(t.id)}
            >
              Load
              <ArrowUpRight />
            </button>
            <button
              className="icon-btn"
              aria-label="Replay exact recipe"
              title="Render again and verify the WAV checksum"
              onClick={() => replay(t.id)}
            >
              <Repeat2 />
            </button>
            <button
              className="icon-btn"
              aria-label="Take information"
              title="Take information"
              onClick={() => inspect(t.id)}
            >
              <Info />
            </button>
            <a
              className="icon-btn"
              aria-label="Download WAV"
              title="Download WAV"
              href={file(t.id)}
              download={t.id + '.wav'}
            >
              <Download />
            </a>
          </div>
        </div>
      ))}
      {more && (
        <button className="basic" onClick={() => setLimit((v) => v + 30)}>
          Load more
        </button>
      )}
    </section>
  )
}

export function TakeDialog({
  id,
  close,
  load,
  replay,
  saveVoice,
}: {
  saveVoice: (recipe: Recipe) => void
  id: string
  close: () => void
  load: (id: string) => void
  replay: (id: string) => void
}) {
  const [data, setData] = useState<{ take: Take; recipe: Recipe } | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    Promise.all([api.take(id), api.recipe(id)])
      .then(([take, recipe]) => setData({ take, recipe }))
      .catch((e) => setProblem(message(e)))
  }, [id])
  const t = data?.take,
    audio = data?.recipe.render.audio
  return (
    <Dialog title="Take information" close={close} wide>
      {t && audio ? (
        <div className="form-body">
          <b>{t.title}</b>
          <p>{t.text}</p>
          <p>
            {t.voice_name}
            {t.version ? ' v' + t.version : ''} · {t.seconds.toFixed(3)} seconds · {t.sample_rate / 1000} kHz{' '}
            {t.channels === 2 ? 'stereo' : 'mono'} · {audio.peak_dbfs} dBFS peak ·{' '}
            {audio.pitch_change_semitones.toFixed(2)} st from varispeed
          </p>
          {!!data?.recipe.request.settings.pitch?.length && (
            <p>
              Pitch edits ·{' '}
              {data.recipe.request.settings.pitch
                .map(
                  (c) =>
                    c.word +
                    ' #' +
                    (c.occurrence ?? 1) +
                    ' (' +
                    (c.preset ?? 'custom') +
                    ', ' +
                    percent(c.strength ?? 1) +
                    ')',
                )
                .join(' · ')}
            </p>
          )}
          {data && (
            <p className="take-mix">
              {Object.entries(data.recipe.render.ratios ?? {}).map(([name, r]) => (
                <span key={name}>
                  {name.slice(3)} <b>{percent(r)}</b>
                </span>
              ))}
            </p>
          )}
          {audio.gain_reduction_db > 0 && (
            <p>Peak protection reduced gain by {audio.gain_reduction_db} dB.</p>
          )}
          {t.warnings.map((w, i) => (
            <p key={i} className="warning">
              {w}
            </p>
          ))}
          <label>
            Take ID
            <CopyValue value={t.id} />
          </label>
          <label>
            Audio file
            <CopyValue value={t.path} />
          </label>
          <label>
            WAV SHA-256
            <CopyValue value={t.sha256} />
          </label>
          {t.dry_path && (
            <label>
              Dry mono file
              <CopyValue value={t.dry_path} />
            </label>
          )}
          <div className="actions take-actions take-downloads">
            <a className="basic" download={t.id + '.wav'} href={file(t.id)}>
              <Download />
              {t.dry_path ? 'Mix WAV' : 'WAV'}
            </a>
            {t.dry_path && (
              <a className="basic" download={t.id + '.dry.wav'} href={file(t.id, 'dry.wav')}>
                <Download />
                Dry WAV
              </a>
            )}
            <a className="basic" download={t.id + '.recipe.json'} href={file(t.id, 'recipe.json')}>
              <FileJson />
              Recipe
            </a>
            {t.alignment_path && (
              <a
                className="basic"
                download={t.id + '.alignment.json'}
                href={file(t.id, 'alignment.json')}
                title="Download per-phoneme timestamps for lip sync"
              >
                <FileJson />
                Alignment
              </a>
            )}
          </div>
          <div className="actions take-actions">
            <button className="basic" onClick={() => data && saveVoice(data.recipe)}>
              <Save />
              Save as voice
            </button>
            <button className="basic" onClick={() => load(id)} title="Load the script and settings">
              Load
            </button>
            <button className="primary" onClick={() => replay(id)}>
              <Repeat2 />
              Render & verify
            </button>
          </div>
        </div>
      ) : (
        <p>{problem || 'Loading…'}</p>
      )}
    </Dialog>
  )
}

export function Progress({ job, cancel }: { job: JobStatus; cancel: () => void }) {
  return (
    <div className="progress-job">
      <div>
        <LoaderCircle className="spin" size={16} />
        <span>{job.message}</span>
        <b>{Math.round(job.progress * 100)}%</b>
        <button className="icon-btn" title="Cancel" aria-label="Cancel render" onClick={cancel}>
          <Square size={13} fill="currentColor" />
        </button>
      </div>
      <progress value={job.progress} max={1} />
    </div>
  )
}
export function Queue({
  jobs,
  cancel,
  close,
}: {
  jobs: JobStatus[]
  cancel: (id: string) => void
  close: () => void
}) {
  return (
    <Dialog title="Render queue" close={close}>
      <div className="form-body">
        {!jobs.length ? (
          <p>All caught up.</p>
        ) : (
          jobs.map((j) => (
            <div className="queue-item" key={j.jobId}>
              <span>
                <b>{j.data.title}</b>
                <small>
                  {j.data.voice_name} · {j.data.source} · {j.message}
                </small>
              </span>
              <button
                className="icon-btn"
                onClick={() => cancel(j.jobId)}
                aria-label={'Cancel ' + j.data.title}
              >
                <X />
              </button>
            </div>
          ))
        )}
      </div>
    </Dialog>
  )
}

// Read-only envelope of the actual WAV. The range input seeks without changing the file.
export function Transport({
  take,
  recipe,
  playing,
  listen,
  inspect,
  problem,
}: {
  take: Take | null
  recipe: Recipe | null
  playing: number
  listen: () => void
  inspect: () => void
  problem: (e: string) => void
}) {
  const player = useRef<HTMLAudioElement>(null)
  const [active, setActive] = useState(false)
  const [position, setPosition] = useState(0)
  const lastPlay = useRef(0)
  const [dryId, setDryId] = useState('')
  const dry = !!take?.dry_path && dryId === take.id
  const trackFile = dry ? 'dry.wav' : 'audio.wav'
  const time = (dry ? take?.dry_seconds : take?.seconds) ?? 0
  const progress = time ? position / time : 0
  const peaks = (dry ? recipe?.render.audio.dry_peaks : recipe?.render.audio.peaks) ?? []
  useEffect(() => {
    setPosition(0)
    setActive(false)
  }, [take?.id, dry])
  useEffect(() => {
    // An explicit press on a library play button is the only external playback trigger.
    if (playing !== lastPlay.current && playing > 0 && player.current && take) {
      lastPlay.current = playing
      player.current.currentTime = 0
      player.current.play().catch((e) => problem(message(e)))
    }
  }, [playing, take, problem])
  const toggle = () => {
    if (!player.current || !take) return
    if (active) player.current.pause()
    else player.current.play().catch((e) => problem(message(e)))
  }
  return (
    <div className="transport">
      <audio
        ref={player}
        preload="metadata"
        src={take ? file(take.id, trackFile) : undefined}
        onPlay={() => setActive(true)}
        onPause={() => setActive(false)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onEnded={() => setPosition(0)}
        onError={() => {
          if (take) problem('Audio file unavailable. Check the take in your library.')
        }}
      />
      <button
        className="transport-play"
        aria-label={active ? 'Pause' : 'Play'}
        disabled={!take}
        onClick={toggle}
      >
        {active ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </button>
      <div className="transport-clip">
        <div className="track-info">
          <button className="track-name" onClick={inspect} disabled={!take} title={take?.title}>
            {take ? (
              <>
                <b>{take.voice_name}</b>
                <span>{take.title}</span>
              </>
            ) : (
              'No take selected'
            )}
          </button>
          {take?.dry_path && <StemPicker dry={dry} select={(v) => setDryId(v ? take.id : '')} />}
          <code>
            {clock(position)} <span>/</span> {clock(time)}
          </code>
        </div>
        <div className="track">
          {peaks.length > 0 ? (
            <svg viewBox="0 0 960 40" preserveAspectRatio="none" aria-hidden="true">
              {peaks.map((p, i) => {
                const h = Math.max(2, Math.sqrt(p) * 39)
                return (
                  <rect
                    key={i}
                    x={3 * i}
                    y={20 - h / 2}
                    width="2"
                    height={h}
                    rx="0.9"
                    fill={i / peaks.length < progress ? '#e4d8ff' : '#a68cdb'}
                  />
                )
              })}
            </svg>
          ) : (
            <div className="no-audio" />
          )}
          <input
            type="range"
            aria-label="Playback position"
            min={0}
            max={time || 1}
            step=".01"
            value={position}
            disabled={!take}
            onChange={(e) => {
              if (player.current) {
                player.current.currentTime = +e.target.value
                setPosition(+e.target.value)
              }
            }}
          />
          {position > 0 && <i style={{ left: progress * 100 + '%' }} />}
        </div>
      </div>
      <div className="player-buttons">
        <button className="icon-btn" onClick={listen} title="Take library" aria-label="Open take library">
          <ListMusic />
        </button>
        {take ? (
          <a
            className="basic download"
            aria-label="Download WAV"
            title={dry ? 'Download dry WAV' : 'Download WAV'}
            href={file(take.id, trackFile)}
            download={take.id + (dry ? '.dry.wav' : '.wav')}
          >
            <Download />
            <span>WAV</span>
          </a>
        ) : (
          <button className="basic download" aria-label="Download WAV" disabled>
            <Download />
            <span>WAV</span>
          </button>
        )}
      </div>
    </div>
  )
}
