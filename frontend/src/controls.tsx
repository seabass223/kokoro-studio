import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, KeyboardEvent } from 'react'
import {
  AudioLines,
  Check,
  ChevronDown,
  CirclePlus,
  CloudDownload,
  Layers3,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { percent, type Catalog, type Edit, type Settings } from './types'

export const colors = ['#b59aff', '#62dbc8', '#ffad7d', '#79b6ff', '#eb8ac2', '#ebcf77']
const colorAt = (i: number) => colors[i % colors.length]
export function Brand() {
  const heights = [4, 12, 21, 27, 28, 26, 21, 16, 21, 26, 28, 27, 21, 12, 4]
  return (
    <div className="brand">
      <svg viewBox="0 0 55 44" aria-hidden="true">
        <defs>
          <linearGradient id="logo" x1="0" y1="0" x2="0.75" y2="1">
            <stop stopColor="#e6caff" />
            <stop offset="1" stopColor="#9767ff" />
          </linearGradient>
        </defs>
        {heights.map((h, i) => (
          <rect
            key={i}
            fill="url(#logo)"
            x={2 + 3.5 * i}
            width="2.7"
            rx="1.35"
            y={42 - Math.abs(i - 7) * 3.25 - h}
            height={h}
          />
        ))}
      </svg>
      <span>
        KOKORO <b>STUDIO</b>
      </span>
    </div>
  )
}
export function NumberBox({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
  disabled = false,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (n: number) => void
  disabled?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const precision = Math.max(0, -Math.floor(Math.log10(step)))
  function apply() {
    if (draft !== null && draft !== '' && isFinite(+draft)) {
      const next = Math.min(max, Math.max(min, +Number((+draft).toFixed(precision))))
      if (next !== +value.toFixed(precision)) onChange(next)
    }
    setDraft(null)
  }
  return (
    <label className="number-box" title={label}>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        aria-label={label}
        disabled={disabled}
        value={draft ?? +value.toFixed(precision)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          }
          if (e.key === 'Escape') setDraft(null)
        }}
      />
      {unit && <span>{unit}</span>}
    </label>
  )
}

export function Range({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  onChange,
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  onChange: (n: number) => void
}) {
  return (
    <input
      className="fader"
      disabled={disabled}
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(+e.target.value)}
      style={{ '--fill': percent((value - min) / (max - min)) } as CSSProperties}
    />
  )
}

export function VoicePicker({
  id,
  catalog,
  choose,
}: {
  id: string
  catalog: Catalog
  choose: (id: string) => void
}) {
  const wrapper = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const uid = useId()
  const all = [
    ...catalog.voices.map((v) => ({
      id: v.voice_id,
      name: v.name,
      info: 'Saved · v' + v.version,
      cached: true,
    })),
    ...catalog.base_voices.map((v) => ({ ...v, info: catalog.languages[v.language] })),
  ]
  const selected = all.find((v) => v.id === id.split('@')[0])
  const results = all.filter((v) =>
    [v.id, v.name, v.info].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
  )
  function show() {
    setQuery('')
    setOpen(true)
    setActive(-1)
  }
  function accept(next: string) {
    if (next) choose(next.trim().toLowerCase())
    setOpen(false)
    wrapper.current?.querySelector('input')?.blur()
  }
  useEffect(() => {
    if (!open) return
    function dismiss(e: PointerEvent) {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [open])
  useEffect(() => {
    if (active >= 0) document.getElementById(uid + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [uid, active])
  function keyboard(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setOpen(false)
      e.currentTarget.blur()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, Math.min(results.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))))
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      const typed = query.trim().toLowerCase()
      const exact = all.find((v) => v.id === typed || v.name.toLowerCase() === typed)
      accept(results[active]?.id ?? exact?.id ?? (typed.includes('@') ? typed : (results[0]?.id ?? typed)))
    }
  }
  return (
    <div
      ref={wrapper}
      className="voice-combo"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <div className="voice-input">
        <AudioLines size={17} />
        <input
          value={open ? query : id || 'Custom blend'}
          role="combobox"
          aria-expanded={open}
          aria-controls={uid}
          aria-label="Voice ID"
          placeholder="Type a voice ID"
          autoComplete="off"
          aria-activedescendant={active >= 0 ? uid + '-' + active : undefined}
          onFocus={show}
          onClick={() => {
            if (!open) show()
          }}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(-1)
            setOpen(true)
          }}
          onKeyDown={keyboard}
        />
        {!open && selected && <span className="selected-name">{selected.name}</span>}
        <button
          className="icon-btn"
          aria-label="Browse voices"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (open ? setOpen(false) : wrapper.current?.querySelector('input')?.focus())}
        >
          <ChevronDown size={16} />
        </button>
      </div>
      {open && (
        <div id={uid} role="listbox" className="combo-menu">
          {results.map((v, i) => (
            <button
              key={v.id}
              id={uid + '-' + i}
              role="option"
              onMouseDown={(e) => e.preventDefault()}
              aria-selected={v.id === selected?.id}
              className={i === active ? 'highlight' : ''}
              onClick={() => accept(v.id)}
            >
              <b>{v.name}</b>
              <code>{v.id}</code>
              <span>{v.info}</span>
              {!v.cached && <CloudDownload size={14} />}
            </button>
          ))}
          {!results.length && <span className="empty-line">Press Enter to load this ID or revision.</span>}
        </div>
      )}
    </div>
  )
}

export function RatioBar({ weights }: { weights: Record<string, number> }) {
  return (
    <div className="ratio-bar" aria-hidden="true">
      {Object.entries(weights).map(([v, w], i) =>
        w > 0 ? <i key={v} style={{ backgroundColor: colorAt(i), flex: w }} /> : null,
      )}
    </div>
  )
}

export function Blend({
  catalog,
  settings,
  edit,
  voiceId,
  choose,
  save,
  modified,
}: {
  catalog: Catalog
  settings: Settings
  edit: Edit
  voiceId: string
  choose: (id: string) => void
  save: () => void
  modified: boolean
}) {
  const entries = Object.entries(settings.blend)
  const sum = entries.reduce((s, [, n]) => s + n, 0)
  const unused = catalog.base_voices.filter((v) => !(v.id in settings.blend))
  const normalize = () =>
    edit({ blend: Object.fromEntries(entries.map(([k, w]) => [k, +((100 * w) / sum).toFixed(6)])) })
  function change(i: number, id: string, weight: number) {
    edit({ blend: Object.fromEntries(entries.map((pair, j) => (i === j ? [id, weight] : pair))) })
  }
  const add = () => {
    const v =
      unused.find((v) => v.cached && v.language === settings.language) ??
      unused.find((v) => v.language === settings.language) ??
      unused[0]
    if (!v) return
    edit({ blend: { ...settings.blend, [v.id]: Math.max(0.1, +(sum / entries.length).toFixed(1)) } })
  }
  return (
    <section className="panel blend">
      <div className="panel-head">
        <h2>
          <Layers3 />
          Voice blend
        </h2>
        <button className="basic save-voice" aria-label="Save voice" onClick={save}>
          <Save />
          Save voice{modified && <span className="changed" title="Unsaved changes" />}
        </button>
      </div>
      <div className="picker-line">
        <span className="label">Voice ID</span>
        <VoicePicker id={voiceId} catalog={catalog} choose={choose} />
      </div>
      <RatioBar weights={settings.blend} />
      <div className="blend-rows">
        {entries.map(([id, weight], i) => {
          const current = catalog.base_voices.find((v) => v.id === id)
          return (
            <div className="blend-row" key={id} style={{ '--color': colorAt(i) } as CSSProperties}>
              <div className="blend-name">
                <i />
                <select
                  aria-label={'Voice ' + (i + 1)}
                  value={id}
                  title={id + ' · ' + catalog.languages[current?.language ?? '']}
                  onChange={(e) => change(i, e.target.value, weight)}
                >
                  {Object.entries(catalog.languages).map(([code, label]) => (
                    <optgroup label={label} key={code}>
                      {catalog.base_voices
                        .filter((v) => v.language === code)
                        .map((v) => (
                          <option key={v.id} value={v.id} disabled={v.id !== id && v.id in settings.blend}>
                            {v.id === id ? v.name : v.name + ' · ' + v.id + (v.cached ? '' : ' ↓')}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
                <ChevronDown size={13} />
              </div>
              <Range
                label={id + ' weight slider'}
                value={weight}
                step={0.1}
                max={Math.max(100, weight)}
                onChange={(n) => change(i, id, n)}
              />
              <NumberBox
                label={id + ' weight'}
                value={weight}
                min={0}
                max={1000000}
                step={0.001}
                onChange={(n) => change(i, id, n)}
              />
              <b className="share">{sum ? percent(weight / sum) : '—'}</b>
              <button
                className="icon-btn"
                disabled={entries.length <= 1}
                onClick={() => edit({ blend: Object.fromEntries(entries.filter((_, j) => i !== j)) })}
                aria-label={'Remove ' + id}
                title={'Remove ' + id}
              >
                <X />
              </button>
            </div>
          )
        })}
      </div>
      <div className="blend-actions">
        <button className="quiet" disabled={!unused.length} onClick={add}>
          <Plus />
          Add voice
        </button>
        {sum > 0 ? (
          Math.abs(sum - 100) > 0.0001 ? (
            <button className="link" onClick={normalize} title="Keep the mix and scale the weights to 100">
              Normalize weights
            </button>
          ) : (
            <span className="subtle with-icon">
              <Check size={14} />
              100% total
            </span>
          )
        ) : (
          <span role="alert" className="danger-text">
            Set a positive weight
          </span>
        )}
      </div>
      {entries.some(([id]) => !catalog.base_voices.find((v) => v.id === id)?.cached) && (
        <div className="small-note">
          <CloudDownload />
          Missing presets download on first render.
        </div>
      )}
    </section>
  )
}

export function Toggle({ label, on, update }: { label: string; on: boolean; update: (on: boolean) => void }) {
  return (
    <button role="switch" aria-checked={on} className="toggle" onClick={() => update(!on)}>
      <i />
      {label}
    </button>
  )
}

interface DialProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  reset: number
  update: (n: number) => void
  description: string
}
function Dial({ label, value, min, max, step, unit, reset, update, description }: DialProps) {
  const start = useRef({ y: 0, value: 0 })
  const angle = -135 + (270 * (value - min)) / (max - min)
  function set(n: number) {
    update(Math.min(max, Math.max(min, +(Math.round(n / step) * step).toFixed(4))))
  }
  const arc = (a: number) =>
    [32 + 28 * Math.sin((a * Math.PI) / 180), 32 - 28 * Math.cos((a * Math.PI) / 180)].join(' ')
  const path = 'M ' + arc(-135) + ' A 28 28 0 ' + (angle > 45 ? 1 : 0) + ' 1 ' + arc(angle)
  return (
    <div className="dial" title={description + ' · Drag vertically or double-click to reset'}>
      <div
        className="dial-face"
        role="slider"
        tabIndex={0}
        aria-label={label + ' dial'}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={value + unit}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = { y: e.clientY, value }
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const delta = ((start.current.y - e.clientY) * (max - min)) / (e.shiftKey ? 1200 : 180)
          set(start.current.value + delta)
        }}
        onDoubleClick={() => set(reset)}
        onKeyDown={(e) => {
          const multiplier = e.shiftKey ? 10 : 1
          if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault()
            set(e.key === 'Home' ? min : max)
          }
          if (e.key.startsWith('Arrow')) {
            e.preventDefault()
            set(value + (['ArrowUp', 'ArrowRight'].includes(e.key) ? step : -step) * multiplier)
          }
        }}
      >
        <svg viewBox="0 0 64 64" fill="none" strokeWidth="2.6" strokeLinecap="round">
          <path d={'M ' + arc(-135) + ' A 28 28 0 1 1 ' + arc(135)} stroke="#4c4958" />
          {angle > -135 && <path d={path} stroke="var(--primary)" />}
          {Array.from({ length: 11 }, (_, i) => (
            <circle
              key={i}
              cx="32"
              cy="0.85"
              r=".75"
              fill="#777281"
              transform={'rotate(' + (-135 + 27 * i) + ' 32 32)'}
            />
          ))}
        </svg>
        <div className="dial-body">
          <i style={{ transform: 'rotate(' + angle + 'deg)' }} />
        </div>
      </div>
      <span>{label}</span>
      <NumberBox label={label} min={min} max={max} step={step} value={value} unit={unit} onChange={set} />
    </div>
  )
}

export function Finish({ settings: s, edit }: { settings: Settings; edit: Edit }) {
  const pitch = 12 * Math.log2(s.varispeed)
  return (
    <section className="panel finish">
      <div className="panel-head">
        <h2>
          <SlidersHorizontal />
          Finishing
        </h2>
        <button
          className="quiet reset-fx"
          title="Reset all finishing settings"
          onClick={() =>
            edit({ varispeed: 1, highpass_hz: 0, deess: 0, room: 0, gain_db: 0, normalize: false })
          }
        >
          <RotateCcw />
          Reset
        </button>
      </div>
      <div className="dials">
        <Dial
          label="Varispeed"
          value={s.varispeed * 100}
          min={50}
          max={200}
          step={0.1}
          unit="%"
          reset={100}
          update={(n) => edit({ varispeed: n / 100 })}
          description="Change pitch and length after synthesis"
        />
        <Dial
          label="Low cut"
          value={s.highpass_hz}
          min={0}
          max={350}
          step={1}
          unit="Hz"
          reset={0}
          update={(n) => edit({ highpass_hz: n })}
          description="High-pass filter to remove low rumble"
        />
        <Dial
          label="De-ess"
          value={s.deess * 100}
          min={0}
          max={100}
          step={1}
          unit="%"
          reset={0}
          update={(n) => edit({ deess: n / 100 })}
          description="Soften sharp S sounds"
        />
        <Dial
          label="Room"
          value={s.room * 100}
          min={0}
          max={100}
          step={1}
          unit="%"
          reset={0}
          update={(n) => edit({ room: n / 100 })}
          description="Add early room reflections"
        />
        <Dial
          label="Gain"
          value={s.gain_db}
          min={-36}
          max={12}
          step={0.1}
          unit="dB"
          reset={0}
          update={(n) => edit({ gain_db: n })}
          description="Adjust level after optional normalization"
        />
      </div>
      <div className="fx-foot">
        <span title="Pitch shift from varispeed">
          Pitch{' '}
          <b>
            {pitch > 0 ? '+' : ''}
            {pitch.toFixed(2)} st
          </b>
        </span>
        <Toggle label="Normalize" on={s.normalize} update={(normalize) => edit({ normalize })} />
      </div>
    </section>
  )
}

export function StemPicker({ dry, select }: { dry: boolean; select: (value: boolean) => void }) {
  return (
    <div className="switcher stem-picker" role="group" aria-label="Audio version">
      <button aria-pressed={!dry} title="Stereo room mix" onClick={() => select(false)}>
        Mix
      </button>
      <button aria-pressed={dry} title="Dry mono voice" onClick={() => select(true)}>
        Dry
      </button>
    </div>
  )
}

export function Blank({
  children,
  button,
  action,
}: {
  children: ReactNode
  button: string
  action: () => void
}) {
  return (
    <div className="empty-state">
      <span>{children}</span>
      <button className="quiet" onClick={action}>
        <CirclePlus />
        {button}
      </button>
    </div>
  )
}
