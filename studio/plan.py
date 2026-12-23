"""Compile the user's script into reviewable, bounded Kokoro passes before inference."""

import re
import unicodedata
from dataclasses import dataclass
from itertools import groupby
from typing import NamedTuple

from pydantic import Field

from .phonetics import transcribe
from .pitch import PitchSpan, resolve_pitch
from .schema import Contract, Mode, Settings, check_phones
from .words import SpokenWord, raw_words, spoken_words

LIMIT = 510
MAX_PARTS = 256
_MARKUP = re.compile(
    r"\[([^\[\]\r\n]+)\]\(/([^/\r\n]+)/\)|\[(\d{1,5})ms(?:@(\d{1,6})ms)?\]", re.IGNORECASE
)
_END = re.compile(r"""[.!?…]+["”')]*?(?=\s|$)|\n+""")
_PUNCT = re.compile(r"""(?<!\d)[.,:]|[.,:](?!\d)|[;!?—…]""")
_ABBREVIATION = re.compile(r"(?i)\b(?:mr|mrs|ms|dr|prof|st|mt|sr|jr|vs|e\.g|i\.e)\.$")


class Mark(Contract):
    position: int  # count of phoneme symbols preceding this break
    after: str
    ms: int
    anchor_ms: int | None = None


class Chunk(Contract):
    sentence: int
    text: str
    phonemes: str
    speed: float
    pauses: list[Mark]
    pitch: list[PitchSpan] = Field(default_factory=list, exclude_if=lambda cues: not cues)


class Plan(Contract):
    chunks: list[Chunk]
    warnings: list[str]
    words: list[SpokenWord] = Field(default_factory=list)

    def restore_words(self, mode: Mode):
        """Older recipes froze each sentence's text and phonemes, without word counts."""
        if self.words:
            return
        for _, chunks in groupby(self.chunks, key=lambda c: c.sentence):
            sentence = list(chunks)
            phones = " ".join(c.phonemes for c in sentence)
            self.words.extend(
                raw_words(phones) if mode == "phonemes" else spoken_words(sentence[0].text, phones)
            )

    def phoneme_script(self) -> str:
        """Editable raw input with the same sentence breaks, speed indices and pause guards."""
        lines = []
        previous = None
        for chunk in self.chunks:
            line = chunk.phonemes
            for mark in reversed(chunk.pauses):
                anchor = f"@{mark.anchor_ms}ms" if mark.anchor_ms is not None else ""
                line = line[: mark.position] + f"[{mark.ms}ms{anchor}]" + line[mark.position :]
            if chunk.sentence == previous:
                lines[-1] += " " + line
            else:
                lines.append(line)
            previous = chunk.sentence
        return "\n".join(lines)


class Override(NamedTuple):
    start: int
    end: int
    phones: str


@dataclass
class Line:
    text: str
    start: int
    end: int


def _plain(s: str) -> str:
    return unicodedata.normalize("NFC", s).replace("’", "'").replace("‘", "'")


def _parse(text: str, mode: Mode) -> tuple[str, list[Override], dict[int, tuple[str, int, int | None]]]:
    clean = ""
    overrides = []
    pauses = {}
    cursor = 0
    for marker in _MARKUP.finditer(text):
        clean += text[cursor : marker.start()]
        cursor = marker.end()
        label, phones, duration, anchor = marker.groups()
        if label:
            if mode != "text":
                raise ValueError("Use the phonemes directly in phonemes mode.")
            if not label.strip() or len(phones) > LIMIT:
                raise ValueError("Check the word and length of the inline pronunciation.")
            overrides.append(
                Override(len(clean), len(clean) + len(label), check_phones(phones.strip()))
            )
            clean += label
        else:
            pos = len(clean.rstrip())
            if pos == 0 or pos in pauses or not 1 <= int(duration) <= 10000:
                raise ValueError("Place a single [1ms] to [10000ms] cue after a word.")
            if anchor and int(anchor) > 600000:
                raise ValueError("Measured time exceeds 600 seconds.")
            pauses[pos] = (clean[:pos].split()[-1], int(duration), int(anchor) if anchor else None)
    clean += text[cursor:]
    if "[" in clean or "]" in clean:
        raise ValueError("Use [180ms] for a pause or [word](/wˈɜɹd/) for pronunciation.")
    if not clean.strip() or "\0" in clean:
        raise ValueError("Please enter a spoken line.")
    return clean, overrides, pauses


def _sentences(text: str, mode: Mode):
    cursor = 0
    boundaries = _END if mode == "text" else re.compile(r"\n+")
    for match in boundaries.finditer(text):
        if mode == "text" and match.group() == "." and _ABBREVIATION.search(text[cursor : match.end()]):
            continue
        end = match.end() if match.group()[0] != "\n" else match.start()
        if text[cursor:end].strip():
            yield Line(text[cursor:end].strip(), cursor, end)
        cursor = match.end()
    if text[cursor:].strip():
        yield Line(text[cursor:].strip(), cursor, len(text))


def _matches(text: str, phrase: str):
    words = r"[ \t]+".join(re.escape(p) for p in _plain(phrase).split())
    return re.finditer(r"(?<![\w'])" + words + r"(?![\w'])", text, re.IGNORECASE)


def _annotations(text, mode, settings, overrides, pauses, warnings):
    if mode == "phonemes":
        if settings.pauses or settings.pronunciations:
            warnings.append(
                "Raw phonemes bypass the voice dictionary and word cues. Use [180ms] for pauses."
            )
        return
    # Inline overrides have highest priority, then longest dictionary matches.
    occupied = bytearray(len(text))
    for start, end, _ in overrides:
        occupied[start:end] = b"\1" * (end - start)
    for word, phones in sorted(settings.pronunciations.items(), key=lambda p: (-len(p[0]), p[0])):
        for match in _matches(text, word):
            a, b = match.span()
            if not any(occupied[a:b]):
                overrides.append(Override(a, b, phones))
                occupied[a:b] = b"\1" * (b - a)
    overrides.sort()
    for cue in settings.pauses:
        match = next(
            (m for index, m in enumerate(_matches(text, cue.after), 1) if index == cue.occurrence), None
        )
        if match is None:
            warnings.append(
                f"Skipped pause after {cue.after!r}, occurrence {cue.occurrence} was absent."
            )
            continue
        pos = match.end()
        # Inline markup may sit on either side of the word's trailing punctuation.
        boundary = pos
        while boundary < len(text) and text[boundary] in ".,;:!?—…":
            boundary += 1
        if any(i in pauses for i in range(pos, boundary + 1)):
            warnings.append(
                f"Only one pause is applied after {cue.after!r}. Inline cues take priority."
            )
        else:
            pauses[pos] = (cue.after, cue.ms, cue.anchor_ms)


def _compile_line(text, line, mode, language, overrides, pauses):
    phones = ""
    marks = []
    words = []

    def add(s):
        nonlocal phones
        if mode == "phonemes":
            phones += s
        else:
            s = s.strip(' \t\r\n"“”()')
            if s:
                reading = transcribe(s, language)
                words.extend(spoken_words(s, reading, language))
                phones += (" " if phones else "") + reading

    # Keep adjacent words together for contextual pronunciation. Only breaks and overrides
    # interrupt the phonemizer. Kokoro still receives the whole sentence in one pass.
    events = {}
    if mode == "text":
        for m in _PUNCT.finditer(text, line.start, line.end):
            events[m.start()] = (m.end(), m.group(), False)
        for start, end, value in overrides:
            if line.start <= start < line.end:
                if end > line.end:
                    raise ValueError("A pronunciation cannot span sentence boundaries.")
                events[start] = (end, value, True)
    cue_positions = {i for i in pauses if line.start < i <= line.end}
    current = line.start
    for pos in sorted(set(events) | cue_positions | {line.end}):
        if pos < current:
            if pos in cue_positions:
                raise ValueError("A pause falls inside a pronunciation override. Split the override.")
            continue
        add(text[current:pos])
        current = pos
        if pos in cue_positions:
            label, ms, anchor = pauses[pos]
            end = len(phones.rstrip())
            if not end:
                raise ValueError("Place the pause after a spoken word.")
            marks.append(Mark(position=end, after=label, ms=ms, anchor_ms=anchor))
        if pos in events:
            current, symbol, is_override = events[pos]
            if is_override:
                words.extend(spoken_words(text[pos:current], symbol))
            phones += (" " if is_override and phones else "") + symbol
    leading = len(phones) - len(phones.lstrip())
    for mark in marks:
        mark.position -= leading
    return check_phones(phones.strip()), marks, raw_words(phones) if mode == "phonemes" else words


def _chunk(phones: str, marks: list[Mark], number: int, text: str, speed: float):
    start = 0
    while start < len(phones):
        end = len(phones)
        if end - start > LIMIT:
            # Prefer breaths and clauses near the limit. Never truncate or split a word.
            end = phones.rfind(" ", start, start + LIMIT + 1)
            if end <= start:
                raise ValueError(
                    "A word exceeds 510 Kokoro symbols. Add spaces or split the transcription."
                )
            clause = max(phones.rfind(p, start, end) for p in ",;:—")
            if clause >= start + LIMIT // 2 and phones[clause + 1] == " ":
                end = clause + 1
        local = [
            m.model_copy(update={"position": m.position - start})
            for m in marks
            if start < m.position <= end
        ]
        yield Chunk(
            sentence=number,
            text=text,
            phonemes=check_phones(phones[start:end]),
            speed=speed,
            pauses=local,
        )
        start = end
        while start < len(phones) and phones[start] == " ":
            start += 1


def compile_plan(script: str, mode: Mode, settings: Settings) -> Plan:
    raw = script.replace("\r\n", "\n").replace("\r", "\n").strip()
    if mode == "text":
        raw = _plain(raw).replace("...", "…")
    text, overrides, pauses = _parse(raw, mode)
    if not settings.anchor_source_sha256 and any(p[2] is not None for p in pauses.values()):
        raise ValueError(
            "Measured pauses require anchor_source_sha256. Use [180ms] for automatic timing."
        )
    warnings = []
    _annotations(text, mode, settings, overrides, pauses, warnings)
    chunks = []
    words = []
    for n, line in enumerate(_sentences(text, mode), 1):
        speed = settings.sentence_speeds[n - 1] if n <= len(settings.sentence_speeds) else None
        phones, marks, spoken = _compile_line(text, line, mode, settings.language, overrides, pauses)
        words.extend(spoken)
        chunks.extend(_chunk(phones, marks, n, line.text, speed or settings.speed))
        if len(chunks) > MAX_PARTS:
            raise ValueError(f"Divide the script into at most {MAX_PARTS} passes per take.")
    if not chunks:
        raise ValueError("Nothing to synthesize.")
    extra = sum(p.ms for c in chunks for p in c.pauses) + (chunks[-1].sentence - 1) * settings.gap_ms
    if extra > 120_000:
        raise ValueError("The total requested silence exceeds two minutes. Shorten the script.")
    plan = Plan(chunks=chunks, warnings=warnings, words=words)
    resolve_pitch(plan, mode, settings.pitch)
    return plan
