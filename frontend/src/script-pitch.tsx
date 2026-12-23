import { Fragment, useLayoutEffect, useRef, type RefObject } from 'react'
import { Listen, passClip, type Player, type Selection } from './audition'
import { CurveIcon } from './curve'
import type { appliedPitch } from './pitch'
import { percent, type Draft } from './types'

type Edits = ReturnType<typeof appliedPitch>

// Leave the native textarea in charge of typing, caret, spelling and copying.
// Only the tinted word backgrounds and underlines show through from this layer.
export function ScriptMarks({
  field,
  text,
  edits,
  raw,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  text: string
  edits: Edits
  raw: boolean
}) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const input = field.current!
    const mirror = layer.current!
    const scroll = () => {
      mirror.scrollTop = input.scrollTop
      mirror.scrollLeft = input.scrollLeft
    }
    const resize = () => {
      mirror.style.width =
        input.getBoundingClientRect().width - (input.offsetWidth - input.clientWidth) + 'px'
      scroll()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(input)
    input.addEventListener('scroll', scroll)
    resize()
    return () => {
      observer.disconnect()
      input.removeEventListener('scroll', scroll)
    }
  }, [field, text, edits])
  return (
    <div aria-hidden="true" className={'script-copy script-marks' + (raw ? ' raw' : '')} ref={layer}>
      {edits.map(({ index, mark }, i) => (
        <Fragment key={index}>
          {text.slice(i ? edits[i - 1].mark.end : 0, mark.start)}
          <mark data-target={index}>{text.slice(mark.start, mark.end)}</mark>
        </Fragment>
      ))}
      {text.slice(edits.at(-1)!.mark.end)}
      {text.endsWith('\n') ? '\u200b' : ''}
    </div>
  )
}

export function ScriptPitch({
  draft,
  edits,
  selection,
  player,
  open,
}: {
  draft: Draft
  edits: Edits
  selection: Selection
  player: Player
  open: (range: Selection) => void
}) {
  const active = edits.find(({ word }) => selection.start >= word.start && selection.end <= word.end)?.index
  const selected = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const chip = selected.current
    const row = chip?.parentElement
    if (!chip || !row) return
    const item = chip.getBoundingClientRect()
    const bounds = row.getBoundingClientRect()
    if (item.left < bounds.left || item.right > bounds.right) row.scrollLeft += item.left - bounds.left - 3
  }, [active, edits])
  return (
    <div className="script-edits" role="group" aria-label="Applied pitch edits">
      {edits.map(({ index, word, target, label, points, strength }) => {
        const name = target.word + (target.occurrence > 1 ? ' #' + target.occurrence : '')
        const line = 'line ' + target.pass_index
        return (
          <div className="script-edit" ref={active === index ? selected : undefined} key={index}>
            <button
              className="edit-curve"
              aria-current={active === index || undefined}
              aria-label={'Edit pitch on ' + name}
              title={name + ' · ' + label + ' · ' + percent(strength) + ' · ' + line}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => open(word)}
            >
              {points && <CurveIcon points={points} />}
              <strong>{name}</strong>
              <span>
                {label}
                {strength !== 1 ? ' ' + percent(strength) : ''}
              </span>
            </button>
            <Listen
              player={player}
              id={'script-pitch:' + index}
              iconOnly
              className="play-curve"
              label={'Play edit on ' + name + ' in ' + line}
              clip={passClip(draft, target.pass_index)}
            />
          </div>
        )
      })}
    </div>
  )
}
