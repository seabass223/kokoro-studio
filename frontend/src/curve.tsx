import { useRef, useState, type PointerEvent } from 'react'
import { clamp, interpolate } from './pitch'

const y = (n: number) => 50 - (clamp(n) * 100) / 12
const signed = (n: number) => (n > 0 ? '+' : '') + n
function path(values: number[]) {
  let d = ''
  let painting = false
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) {
      painting = false
      continue
    }
    d += (painting ? 'L' : 'M') + ((100 * i) / (values.length - 1)).toFixed(2) + ' ' + y(values[i]).toFixed(2)
    painting = true
  }
  return d
}

export function CurveIcon({ points }: { points: number[] }) {
  return (
    <svg className="curve-icon" viewBox="0 0 32 20" aria-hidden="true">
      <polyline
        points={points.map((n, i) => 2 + (28 * i) / (points.length - 1) + ',' + (11 - n * 1.7)).join(' ')}
        stroke="currentColor"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.9"
      />
      <circle cx="30" cy={11 - points.at(-1)! * 1.7} r="1.9" fill="currentColor" />
    </svg>
  )
}

export function Curve({
  natural,
  points,
  strength,
  change,
}: {
  natural: number[]
  points: number[]
  strength: number
  change: (values: number[]) => void
}) {
  const chart = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<number | null>(null)
  function adjust(i: number, n: number) {
    const value = Math.round(clamp(n) * 10) / 10
    if (value !== points[i]) change(points.map((p, j) => (j === i ? value : p)))
  }
  function drag(e: PointerEvent<HTMLButtonElement>, i: number) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const rect = chart.current!.getBoundingClientRect()
    adjust(i, 6 - ((e.clientY - rect.top) * 12) / rect.height)
  }
  const mix = natural.map(
    (v, i) => v + strength * Math.max(-9, Math.min(9, interpolate(points, i / (natural.length - 1)) - v)),
  )
  return (
    <div className="pitch-graph">
      <div className="pitch-plot" ref={chart}>
        {[6, 3, 0, -3, -6].map((n) => (
          <div className={'pitch-tick' + (n === 0 ? ' zero' : '')} key={n} style={{ top: y(n) + '%' }}>
            <span>{signed(n)}</span>
          </div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {points.map((_, i) => (
            <line
              key={i}
              x1={(i * 100) / (points.length - 1)}
              x2={(i * 100) / (points.length - 1)}
              y1={0}
              y2={100}
            />
          ))}
          <path className="original-path" d={path(natural)} />
          {strength > 0 && strength < 1 && <path className="blend-path" d={path(mix)} />}
          <path className="target-path" d={path(points)} />
        </svg>
        {points.map((value, i) => (
          <button
            key={i}
            className="pitch-point"
            role="slider"
            aria-label={'Pitch point ' + (i + 1)}
            aria-orientation="vertical"
            aria-valuemin={-6}
            aria-valuemax={6}
            aria-valuenow={value}
            aria-valuetext={signed(value) + ' semitones'}
            style={{ left: (i * 100) / (points.length - 1) + '%', top: y(value) + '%' }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              setCurrent(i)
            }}
            onPointerMove={(e) => drag(e, i)}
            onLostPointerCapture={() => setCurrent(null)}
            onFocus={() => setCurrent(i)}
            onBlur={() => setCurrent(null)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 1 : 0.1
              const updates: Record<string, number> = {
                ArrowUp: value + step,
                ArrowRight: value + step,
                ArrowDown: value - step,
                ArrowLeft: value - step,
                Home: -6,
                End: 6,
              }
              if (Object.hasOwn(updates, e.key)) {
                e.preventDefault()
                adjust(i, updates[e.key])
                setCurrent(i)
              }
            }}
          >
            <span className="pitch-dot" />
            <span
              aria-hidden="true"
              className={'pitch-tip' + (current === i ? ' active' : '') + (value > 3 ? ' down' : '')}
            >
              {signed(value)}
            </span>
          </button>
        ))}
        <span className="pitch-start">Start</span>
        <span className="pitch-end">End</span>
      </div>
    </div>
  )
}
