"""Turn Kokoro's duration output into timed words on the finished WAV clock."""

import json
from collections.abc import Iterator
from typing import NamedTuple

import numpy as np

from .dsp import TICK, output_clock
from .plan import Plan
from .schema import NON_SPEECH, Settings
from .words import raw_words

# FaceCue accepts the IPA spelling of a tap and schwa, and American GOAT.
# The synthesis alphabet and the frozen phoneme script remain untouched.
_ENGLISH = {"T": "ɾ", "ᵊ": "ə", "Q": "O", "S": "s", "ʦ": "ts", "ʣ": "dz"}
_STRESS = {"ˈ": 1, "ˌ": 2}


class Phone(NamedTuple):
    symbol: str
    stress: int
    start: int
    end: int


def _phones(symbols: str, clock: np.ndarray) -> list[Phone]:
    """Use the stress token's frames for the following sound, leaving punctuation silent."""
    result = []
    stress = 0
    onset = None
    for i, char in enumerate(symbols):
        if char in _STRESS:
            onset = int(clock[i])
            stress = _STRESS[char]
            continue
        if char not in NON_SPEECH:
            start = int(clock[i]) if onset is None else onset
            result.append(Phone(char, stress, start, int(clock[i + 1])))
        elif char in "ːʰʲ̃" and result:
            result[-1] = result[-1]._replace(end=int(clock[i + 1]))
        stress, onset = 0, None
    return result


def _timeline(
    plan: Plan, clocks: list[np.ndarray], passes: list[dict], arranged_samples: int
) -> Iterator[Phone]:
    """Clip each run between actual splices, then move it past preceding inserted silence."""
    # The measured endpoint can shorten the last pass. Do not include tail padding or reverb.
    stop = arranged_samples - sum(p["source_samples"] for part in passes for p in part["pauses"])
    extra = 0
    for chunk, clock, part in zip(plan.chunks, clocks, passes, strict=True):
        base = part["source_sample"]
        cuts = [
            (mark.position, pause["source_sample"], pause["source_samples"])
            for mark, pause in zip(chunk.pauses, part["pauses"], strict=True)
        ]
        cuts.append((len(chunk.phonemes), min(stop, base + part["source_samples"]), 0))
        first, cursor = 0, base
        for last, limit, gap in cuts:
            phones = _phones(chunk.phonemes[first:last], clock[first : last + 1])
            if phones:
                # A predicted hold can outlast the trimmed audio. Reserve a short
                # release for every remaining consonant instead of dropping it.
                step = min(TICK, (limit - cursor) // (2 * len(phones)))
                # At 2× varispeed four native samples still give two output frames
                # for a tied pair like ʦ, even at the lowest output rate.
                if step < 4:
                    raise ValueError("Not enough audio between cuts for phoneme timing.")
                for i, phone in enumerate(phones):
                    latest = limit - (len(phones) - i) * step
                    start = min(max(cursor, base + phone.start), latest)
                    end = min(max(start + step, base + phone.end), latest + step)
                    yield Phone(phone.symbol, phone.stress, start + extra, end + extra)
                    cursor = end
            first, cursor = last, limit
            extra += gap


def alignment_bytes(
    plan: Plan, clocks: list[np.ndarray], passes: list[dict], arranged_samples: int, settings: Settings
) -> bytes:
    """Serialize once. HTTP, MCP and the recipe digest must all use these exact bytes."""
    frame = output_clock(settings)
    aliases = _ENGLISH if settings.language.startswith("en-") else {}
    timeline = _timeline(plan, clocks, passes, arranged_samples)
    words = []
    labels = plan.words or [w for c in plan.chunks for w in raw_words(c.phonemes)]
    for label in labels:
        phones = []
        for _ in range(label.phone_count):
            phone = next(timeline, None)
            if phone is None:
                raise ValueError("Missing phonemes in the saved speech plan.")
            symbols = aliases.get(phone.symbol, phone.symbol)
            start, end = frame(phone.start), frame(phone.end)
            for i, symbol in enumerate(symbols):
                # A tied sound such as ʦ occupies a single interval in the model.
                a = start + (end - start) * i // len(symbols)
                b = start + (end - start) * (i + 1) // len(symbols)
                phones.append(
                    {
                        "symbol": symbol,
                        "stress": phone.stress if i == 0 else 0,
                        "start": round(a / settings.output_hz, 6),
                        "end": round(b / settings.output_hz, 6),
                    }
                )
        words.append({"text": label.text, "phones": phones})
    if not words or next(timeline, None) is not None:
        raise ValueError("The word boundaries do not match the rendered phonemes.")
    data = {"alphabet": "kokoro", "words": words}
    return (json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
