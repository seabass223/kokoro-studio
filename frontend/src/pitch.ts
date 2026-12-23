import type { Selection } from './audition'
import type { Draft, Mode, PitchCue, PitchTarget, PitchTrace, Preview } from './types'

export type Focus = { index: number; first: number; last: number }

// An isolated excerpt starts counting occurrences at one, even when it
// begins midway through a script. Keep raw groups case sensitive.
export function excerptPitch(cues: PitchCue[], before: string, mode: Mode): PitchCue[] {
  if (!before || !cues.length) return cues
  const plain = before.replace(/\[([^[\]]+)\]\(\/[^/]+\/\)/g, '$1').replace(/\[\d+ms(?:@\d+ms)?\]/gi, '')
  const key = (word: string) => (mode === 'phonemes' ? word : word.replaceAll('’', "'").toLowerCase())
  const labels =
    mode === 'phonemes'
      ? plain.split(/\s+/u).map((s) => s.replace(/^[;:,.!?—…"()“”]+|[;:,.!?—…"()“”]+$/g, ''))
      : (plain.match(/\d+(?:,\d{3})*(?:\.\d+)?(?:st|nd|rd|th)?|\p{L}+(?:['’]\p{L}+)*|[&%+]/giu) ?? [])
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(key(label), (counts.get(key(label)) ?? 0) + 1)
  return cues.flatMap((cue) => {
    const occurrence = (cue.occurrence ?? 1) - (counts.get(key(cue.word)) ?? 0)
    return occurrence > 0 ? [{ ...cue, occurrence }] : []
  })
}

export function matches(cue: PitchCue, target: PitchTarget, mode: Mode) {
  const key = (s: string) => (mode === 'phonemes' ? s : s.replaceAll('’', "'").toLowerCase())
  return key(cue.word) === key(target.word) && (cue.occurrence ?? 1) === target.occurrence
}

export function focusWord(target: PitchTarget, index: number, cue?: PitchCue): Focus {
  const first = (cue?.phone_start ?? 1) - 1
  const last = (cue?.phone_end ?? cue?.phone_start ?? target.phones.length) - 1
  return last < target.phones.length
    ? { index, first, last }
    : { index, first: 0, last: target.phones.length - 1 }
}

// The textarea, the applied annotations and the editor use the same word
// positions. Hide markup without shifting the offsets or matching its sounds.
export function scriptRanges(text: string, targets: PitchTarget[]): (Selection | null)[] {
  const script = text
    .replace(/\[\d+ms(?:@\d+ms)?\]/gi, (s) => ' '.repeat(s.length))
    .replace(
      /\[([^\[\]]+)\]\(\/[^/]+\/\)/g,
      (s, label) => ' ' + label + ' '.repeat(s.length - label.length - 1),
    )
    .replaceAll('’', "'")
  let cursor = 0
  return targets.map((target) => {
    const start = script.indexOf(target.word.replaceAll('’', "'"), cursor)
    if (start < 0) return null
    cursor = start + target.word.length
    return { start, end: cursor }
  })
}

export function appliedPitch(draft: Draft, preview: Preview, ranges: (Selection | null)[]) {
  const { pitch_targets: targets, pitch_presets: presets } = preview
  return targets.flatMap((target, index) => {
    const word = ranges[index]
    const cue = draft.settings.pitch?.find((c) => matches(c, target, draft.mode))
    if (!word || !cue || (cue.phone_end ?? cue.phone_start ?? 1) > target.phones.length) return []
    const preset = cue.preset ? presets[cue.preset] : null
    const { first, last } = focusWord(target, index, cue)
    const mark =
      draft.mode === 'phonemes' && cue.phone_start
        ? {
            start: word.start + target.offsets[first] - target.offsets[0],
            end: word.start + target.offsets[last + 1] - target.offsets[0],
          }
        : word
    return [
      {
        index,
        word,
        mark,
        target,
        label: preset?.label ?? 'Custom',
        points: cue.points ?? preset?.points,
        strength: cue.strength ?? 1,
      },
    ]
  })
}

export function initialFocus(draft: Draft, preview: Preview, range: Selection, inPreview: boolean): Focus {
  const targets = preview.pitch_targets
  const raw = inPreview || draft.mode === 'phonemes'
  const ranges = inPreview ? [] : scriptRanges(draft.text, targets)
  const starts: number[] = []
  let cursor = 0
  for (const chunk of preview.plan.chunks) {
    starts.push(cursor)
    cursor += chunk.phonemes.length + 1
  }
  let nearest = -1
  const focus = (index: number) =>
    focusWord(
      targets[index],
      index,
      draft.settings.pitch?.find((c) => matches(c, targets[index], draft.mode)),
    )
  for (const [index, target] of targets.entries()) {
    const base = starts[target.pass_index - 1]
    const start = inPreview ? base + target.offsets[0] : ranges[index]?.start
    if (start === undefined) continue
    const end = inPreview ? base + target.offsets.at(-1)! : start + target.word.length
    if (start <= range.start) nearest = index
    if (!(range.start || range.end) || range.end < start || range.start >= end) continue
    if (!raw || range.start === range.end) return focus(index)
    const positions = target.offsets.map((off) => start + off - target.offsets[0])
    const first = positions.slice(1).findIndex((off) => off > range.start)
    const last = positions.slice(0, -1).findLastIndex((off) => off < range.end)
    return first >= 0 && last >= first && (first > 0 || last < target.phones.length - 1)
      ? { index, first, last }
      : focus(index)
  }
  const lastCue = draft.settings.pitch?.at(-1)
  const previous = lastCue ? targets.findIndex((t) => matches(lastCue, t, draft.mode)) : -1
  return focus(range.start && nearest >= 0 ? nearest : previous >= 0 ? previous : targets.length - 1)
}

export const clamp = (n: number) => Math.min(6, Math.max(-6, n))
export function interpolate(values: number[], x: number) {
  const pos = x * (values.length - 1)
  const left = Math.floor(pos)
  return values[left] + (pos - left) * (values[Math.min(values.length - 1, left + 1)] - values[left])
}

export function naturalPitch(trace: PitchTrace, t: PitchTarget, { first, last }: Focus) {
  const hz = trace.natural_hz.slice(trace.edges[t.offsets[first]], trace.edges[t.offsets[last + 1]])
  const voiced = hz.filter((v) => v >= trace.voiced_hz)
  if (voiced.length < 2) return null
  const start = hz.findIndex((v) => v >= trace.voiced_hz)
  const end = hz.findLastIndex((v) => v >= trace.voiced_hz)
  const head = voiced.slice(0, Math.min(5, Math.ceil(voiced.length / 4))).sort((a, b) => a - b)
  const reference = (head[Math.floor((head.length - 1) / 2)] + head[Math.floor(head.length / 2)]) / 2
  const values = hz
    .slice(start, end + 1)
    .map((v) => (v >= trace.voiced_hz ? 12 * Math.log2(v / reference) : NaN))
  const points = Array.from({ length: 5 }, (_, i) => {
    const at = Math.round((i / 4) * (values.length - 1))
    let step = 0
    while (!Number.isFinite(values[at + step]) && !Number.isFinite(values[at - step])) step++
    return (
      Math.round(10 * clamp(Number.isFinite(values[at + step]) ? values[at + step] : values[at - step])) / 10
    )
  })
  return { values, points, hz: Math.round(reference), ms: Math.round(values.length * trace.frame_ms) }
}
