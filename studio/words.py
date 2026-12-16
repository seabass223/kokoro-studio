"""Keep transcript anchors separate from the symbols sent to the voice model."""

import re
import unicodedata
from itertools import accumulate

from pydantic import Field

from .phonetics import transcribe
from .schema import NON_SPEECH, PUNCTUATION, Contract

# Match FaceCue's English anchors. A number stays one word even if spoken as several.
_TOKEN = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?(?:st|nd|rd|th)?|[^\W\d_]+(?:['’][^\W\d_]+)*|[&%+]", re.I)
_REMOVE = str.maketrans("", "", "".join(NON_SPEECH))
_KEEP_SPACES = str.maketrans("", "", "".join(NON_SPEECH - {" "}))


class SpokenWord(Contract):
    text: str = Field(min_length=1)
    phone_count: int = Field(ge=1)


def _reference(word: str, language: str | None) -> str:
    if language:
        try:
            return transcribe(word, language).translate(_KEEP_SPACES)
        except (ValueError, RuntimeError):
            # A token may only be pronounceable in context. Never change that reading.
            pass
    return word


def _match_prefix(reference: str, reading: str, final: bool) -> list[int]:
    """Map each reference symbol to an end offset in the closest spoken prefix."""
    # Minimum edit distance, with a strong preference for matching separators.
    # Keep only the previous cost row and one byte per backtracking step.
    match, delete, insert = 0, 1, 2
    previous = list(range(len(reading) + 1))
    trace = []
    for i, a in enumerate(reference, 1):
        costs = [i]
        steps = bytearray(len(reading) + 1)
        steps[0] = delete
        for j, b in enumerate(reading, 1):
            penalty = 0 if a == b else 3 if a == " " or b == " " else 1
            cost = previous[j - 1] + penalty
            if previous[j] + 1 < cost:
                cost = previous[j] + 1
                steps[j] = delete
            if costs[-1] + 1 < cost:
                cost = costs[-1] + 1
                steps[j] = insert
            costs.append(cost)
        trace.append(steps)
        previous = costs
    # Only the last window needs to account for all remaining sounds.
    j = len(reading) if final else previous.index(min(previous))
    offsets = []
    for steps in reversed(trace):
        while steps[j] == insert:
            j -= 1
        offsets.append(j)
        if steps[j] == match:
            j -= 1
    return offsets[::-1]


def _match(reference: str, reading: str) -> list[int]:
    """Use overlapping windows so a long line needs no script-sized edit matrix."""
    offsets = [0]
    window, overlap = 96, 32
    for start in range(0, len(reference), window - overlap):
        pos = offsets[-1]
        final = start + window >= len(reference)
        left = reference[start : start + window]
        right = reading[pos:] if final else reading[pos : pos + 2 * window]
        mapped = _match_prefix(left, right, final)
        # Revisit the trailing symbols with more context before committing their cuts.
        offsets.extend(pos + j for j in (mapped if final else mapped[:-overlap]))
        if final:
            break
    return offsets


def _boundaries(labels: list[str], groups: list[str], language: str | None) -> list[int]:
    """Map isolated readings onto a joined or expanded contextual reading.

    Only the word boundaries are inferred here. The actual phones and every duration
    come from the original contextual pass. A frozen replay never calls eSpeak.
    """
    refs = [_reference(label, language) for label in labels]
    # Match the intervening spaces, too. A linking consonant can occur at the end
    # of a contextual word (e.g. "summer of 2026") but not in its isolated reading.
    reference = " ".join(refs)
    contextual = " ".join(groups)
    ends = list(accumulate(len(w) + 1 for w in refs))
    counts = [0, *accumulate(ch != " " for ch in contextual)]
    positions = _match(reference, contextual) if language and reference != contextual else None
    cuts = []
    for i, pos in enumerate(ends[:-1]):
        # Phrase overrides and legacy recipes can lack both spaces and isolated
        # pronunciations. Estimate those missing boundaries from the written labels.
        predicted = positions[pos] if positions else round(pos * len(contextual) / len(reference))
        low = cuts[-1] + 1 if cuts else 1
        cuts.append(min(max(low, counts[predicted]), counts[-1] - len(labels) + i + 1))
    return [*cuts, counts[-1]]


def spoken_words(text: str, phones: str, language: str | None = None) -> list[SpokenWord]:
    """Count spoken symbols per source word before splitting a line into model passes."""
    groups = [g for part in phones.split() if (g := part.translate(_REMOVE))]
    if not groups:
        return []
    # Combining vowel marks in scripts such as Devanagari belong to their base letters.
    if any(unicodedata.category(ch).startswith("M") for ch in text):
        labels = [w for part in text.split() if (w := part.strip(PUNCTUATION))]
    else:
        labels = _TOKEN.findall(text)
    # A number can expand at the same time as a phrase is joined, so even equal
    # counts can be misleading (e.g. "from the 42 people").
    may_expand = language and any(w[0].isdigit() for w in labels)
    if len(labels) == len(groups) and not may_expand:
        return [SpokenWord(text=w, phone_count=len(g)) for w, g in zip(labels, groups, strict=True)]
    count = sum(map(len, groups))
    if len(labels) <= 1 or len(labels) > count:
        # Some multi-word pronunciation overrides deliberately supply just one sound.
        return [SpokenWord(text=" ".join(labels) or text.strip(), phone_count=count)]
    ends = _boundaries(labels, groups, language)
    return [
        SpokenWord(text=word, phone_count=end - start)
        for word, start, end in zip(labels, [0, *ends[:-1]], ends, strict=True)
    ]


def raw_words(phones: str) -> list[SpokenWord]:
    """Raw scripts have no transcript. Label each group with its Kokoro spelling."""
    return [
        SpokenWord(text=part.strip(PUNCTUATION), phone_count=len(sounds))
        for part in phones.split()
        if (sounds := part.translate(_REMOVE))
    ]
