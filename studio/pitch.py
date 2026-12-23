"""Word anchors and voiced pitch curves for the pinned Kokoro v1 graph."""

from collections import Counter
from typing import TYPE_CHECKING

import numpy as np

from .schema import NON_SPEECH, Contract, Mode, PitchCue, key

if TYPE_CHECKING:
    from .plan import Plan

# The editor, MCP guidance and render planner all use these same shapes.
PRESETS = {
    "question": {
        "label": "Question",
        "points": [0, 0, 1, 3, 5],
        "use": "Lift the last meaningful word for curiosity or a yes/no question.",
    },
    "fall": {
        "label": "Fall",
        "points": [0, 0, -1, -2, -4],
        "use": "Let the last word settle for certainty, closure or a firm answer.",
    },
    "emphasis": {
        "label": "Emphasis",
        "points": [0, 1.5, 4, 2, 0],
        "use": "Peak on the word that carries contrast or surprise, then return.",
    },
    "soften": {
        "label": "Soften",
        "points": [0, -0.5, -1, -1.5, -2],
        "use": "Ease down on a reassuring or sympathetic word. Keep the strength low.",
    },
    "excited": {
        "label": "Excited",
        "points": [0, 3, 5, 4, 2],
        "use": "Lift an important word early for delight or enthusiasm.",
    },
    "uncertain": {
        "label": "Uncertain",
        "points": [0, -1, -2, 0, 3],
        "use": "Dip then rise for doubt, hesitation or a tentative suggestion.",
    },
}


class PitchSpan(Contract):
    """Resolved, frozen symbol offsets within a model pass, independent of later preset changes."""

    word: str
    occurrence: int
    start: int
    end: int
    points: list[float]
    strength: float


class PitchTarget(Contract):
    word: str
    occurrence: int
    pass_index: int
    # One contiguous symbol range per sound, including its stress or length marks.
    phones: list[str]
    offsets: list[int]


def targets(plan: "Plan", mode: Mode) -> list[PitchTarget]:
    """Reuse the transcript-to-sound counts used by alignment, including word overrides."""
    sounds = []
    for number, chunk in enumerate(plan.chunks, 1):
        start = None
        for i, char in enumerate(chunk.phonemes):
            if char in "ˈˌ":
                start = i
                continue
            if char not in NON_SPEECH:
                sounds.append((number, i if start is None else start, i + 1))
            elif char in "ːʰʲ̃↓→↗↘" and sounds and sounds[-1][0] == number and sounds[-1][2] == i:
                sounds[-1] = (number, sounds[-1][1], i + 1)
            start = None
    occurrences = Counter()
    result = []
    cursor = 0
    for word in plan.words:
        label = word.text if mode == "phonemes" else key(word.text)
        occurrences[label] += 1
        group = sounds[cursor : cursor + word.phone_count]
        cursor += word.phone_count
        # An expanded phrase may straddle two model passes. Never silently move
        # a curve onto a partial word or a different occurrence.
        if not group or group[0][0] != group[-1][0]:
            continue
        number = group[0][0]
        symbols = plan.chunks[number - 1].phonemes
        result.append(
            PitchTarget(
                word=word.text,
                occurrence=occurrences[label],
                pass_index=number,
                phones=[symbols[a:b] for _, a, b in group],
                offsets=[a for _, a, _ in group] + [group[-1][2]],
            )
        )
    return result


def resolve_pitch(plan: "Plan", mode: Mode, cues: list[PitchCue]):
    if not cues:
        return
    normalize = (lambda word: word) if mode == "phonemes" else key
    by_word = {(normalize(t.word), t.occurrence): t for t in targets(plan, mode)}
    seen = set()
    for cue in cues:
        match = (normalize(cue.word), cue.occurrence)
        if match in seen:
            raise ValueError(f"Use one pitch cue per occurrence of {cue.word!r}.")
        seen.add(match)
        target = by_word.get(match)
        if target is None:
            plan.warnings.append(f"Pitch skipped. No match for {cue.word!r} #{cue.occurrence}.")
            continue
        first = (cue.phone_start or 1) - 1
        last = cue.phone_end or cue.phone_start or len(target.phones)
        if last > len(target.phones):
            plan.warnings.append(
                f"Pitch skipped. {cue.word!r} #{cue.occurrence} has only {len(target.phones)} sounds."
            )
            continue
        points = PRESETS[cue.preset]["points"] if cue.preset else cue.points
        plan.chunks[target.pass_index - 1].pitch.append(
            PitchSpan(
                word=target.word,
                occurrence=cue.occurrence,
                start=target.offsets[first],
                end=target.offsets[last],
                points=points,
                strength=cue.strength,
            )
        )


def phoneme_cues(plan: "Plan", cues: list[PitchCue]) -> list[PitchCue]:
    """Translate text cues when opening the exact same script as raw phonemes."""
    if not cues:
        return []
    from .words import raw_words

    raw = plan.model_copy(update={"words": [w for c in plan.chunks for w in raw_words(c.phonemes)]})
    by_sound = {
        (t.pass_index, offset): t for t in targets(raw, "phonemes") for offset in t.offsets[:-1]
    }
    spans = {
        (key(span.word), span.occurrence): (i, span)
        for i, chunk in enumerate(plan.chunks, 1)
        for span in chunk.pitch
    }
    converted = []
    used = set()
    for cue in cues:
        match = spans.get((key(cue.word), cue.occurrence))
        if match:
            i, span = match
            target = by_sound.get((i, span.start))
            if target and span.end in target.offsets and (target.word, target.occurrence) not in used:
                first = target.offsets.index(span.start) + 1
                last = target.offsets.index(span.end)
                whole = first == 1 and last == len(target.phones)
                cue = cue.model_copy(
                    update={
                        "word": target.word,
                        "occurrence": target.occurrence,
                        "phone_start": None if whole else first,
                        "phone_end": None if whole else last,
                    }
                )
        used.add((cue.word, cue.occurrence))
        converted.append(cue)
    return converted


# F0 runs at 80 Hz. Acoustic onset leads the duration clock by three 40 Hz ticks.
VOICED_HZ = 65.0


def frame_edges(ticks: np.ndarray) -> np.ndarray:
    return np.maximum(0, (np.cumsum(ticks[:-1]) - 3) * 2)


def curve(pitch: np.ndarray, edges: np.ndarray, spans: list[PitchSpan]) -> np.ndarray:
    """Move voiced F0 toward semitone targets, retaining low/unvoiced frames and timing."""
    scale = np.ones_like(pitch)
    for span in spans:
        if not span.strength:
            continue
        start, end = int(edges[span.start]), int(edges[span.end])
        voiced = np.flatnonzero(pitch[start:end] >= VOICED_HZ) + start
        if len(voiced) < 2:
            continue
        first, last = voiced[0], voiced[-1]
        # Register follows the speaker at the start, ignoring short onset fluctuations.
        reference = np.median(pitch[voiced[: min(5, (len(voiced) + 3) // 4)]])
        position = (voiced - first) / (last - first)
        target = np.interp(position, np.linspace(0, 1, len(span.points)), span.points)
        natural = 12 * np.log2(pitch[voiced] / reference)
        shift = np.clip(target - natural, -9, 9) * span.strength
        # Taper the edges only where neighboring voiced frames would meet a jump.
        if first and pitch[first - 1] >= VOICED_HZ:
            shift *= np.minimum(1, (voiced - first + 1) / 3)
        if last + 1 < len(pitch) and pitch[last + 1] >= VOICED_HZ:
            shift *= np.minimum(1, (last - voiced + 1) / 3)
        scale[voiced] = np.exp2(shift / 12)
    return scale
