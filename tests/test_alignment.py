"""The clock is that of the finished PCM, even when the spoken script is edited."""

import json
from fractions import Fraction

import numpy as np
import pytest

from studio import SAMPLE_RATE
from studio.dsp import TICK
from studio.plan import compile_plan
from studio.schema import NON_SPEECH, Settings


def render(engine, script, settings, mode="phonemes"):
    plan = compile_plan(script, mode, settings)
    files, report = engine.render(plan, settings, lambda *_: None)
    alignment = json.loads(files["alignment.json"])
    assert set(alignment) == {"alphabet", "words"} and alignment["alphabet"] == "kokoro"
    previous = settings.lead_ms / 1000
    for word in alignment["words"]:
        assert set(word) == {"text", "phones"} and word["text"] and word["phones"]
        for phone in word["phones"]:
            assert set(phone) == {"symbol", "stress", "start", "end"}
            assert phone["symbol"] not in NON_SPEECH and phone["stress"] in (0, 1, 2)
            assert previous <= phone["start"] < phone["end"]
            previous = phone["end"]
    assert previous <= report["audio"]["dry_seconds"] - settings.tail_ms / 1000 + 1e-6
    return alignment["words"], report


def test_measured_durations_stress_trim_and_punctuation(engine):
    def infer(chunk, style):
        assert chunk.phonemes == "ɡˈO, bˌiː!"
        ticks = np.array([8, 2, 1, 5, 3, 2, 1, 2, 4, 1, 2, 6])
        audio = np.ones(ticks.sum() * TICK) * 0.2
        audio[:3000] = 0  # 1200 samples cut after the 1800-sample safety margin.
        return audio, ticks

    engine.model.infer = infer
    settings = Settings(output_hz=48000, lead_ms=100, tail_ms=240, varispeed=1.25, room=0.08)
    words, result = render(engine, "ɡˈO, bˌiː!", settings)
    assert result["audio"]["seconds"] > result["audio"]["dry_seconds"]
    assert [w["text"] for w in words] == ["ɡˈO", "bˌiː"]
    assert words[0]["phones"] == [
        dict(symbol="ɡ", start=0.16, end=0.2, stress=0),
        dict(symbol="O", start=0.2, end=0.32, stress=1),
    ]
    assert words[1]["phones"] == [
        dict(symbol="b", start=0.42, end=0.44, stress=0),
        dict(symbol="i", start=0.44, end=0.58, stress=2),
    ]


@pytest.mark.parametrize("clock", ["source", "output"])
@pytest.mark.parametrize("hz", [24000, 48000])
def test_pauses_and_sentence_starts_share_one_clock(engine, clock, hz):
    settings = Settings(
        pause_clock=clock, output_hz=hz, lead_ms=321, varispeed=0.937, gap_ms=47, tail_ms=125
    )
    words, result = render(engine, "b[137ms] d[219ms] k.\np", settings)
    a, b = result["passes"]
    first, second = a["pauses"]
    factor = Fraction(hz * 1000, SAMPLE_RATE * 937)

    def frame(sample):
        return round(sample * factor) + round(0.321 * hz)

    def gap(ms):
        return round(ms * 24 * (0.937 if clock == "output" else 1))

    extra = 0
    for i, mark in enumerate((first, second)):
        start = mark["source_sample"] + extra
        assert mark["sample"] == frame(start)
        assert mark["samples"] == frame(start + gap(mark["ms"])) - frame(start)
        assert round(words[i]["phones"][-1]["end"] * hz) <= mark["sample"]
        assert round(words[i + 1]["phones"][0]["start"] * hz) >= frame(start + gap(mark["ms"]))
        extra += gap(mark["ms"])
    assert b["start_sample"] == frame(a["source_samples"] + gap(47) + extra)
    assert [round(w["phones"][0]["start"] * hz) for w in words] == [
        frame(3 * TICK),
        frame(max(5 * TICK, first["source_sample"]) + gap(137)),
        frame(max(7 * TICK, second["source_sample"]) + extra),
        frame(a["source_samples"] + gap(47) + extra + 3 * TICK),
    ]


def test_clipped_release_and_trailing_pause(engine):
    def infer(chunk, style):
        ticks = np.array([6, 2, 12, 2, 2, 6])
        audio = np.ones(ticks.sum() * TICK) * 0.4
        audio[7301:] = 0  # Trim to 9600 samples, during the long vowel.
        return audio, ticks

    engine.model.infer = infer
    words, report = render(engine, "hɛlp[200ms]", Settings())
    phones = words[0]["phones"]
    assert "".join(p["symbol"] for p in phones) == "hɛlp"
    assert [p["end"] for p in phones] == [0.125, 0.35, 0.375, 0.4]
    assert report["audio"]["seconds"] == 0.6


def test_expansions_joined_words_and_english_spelling(engine):
    line = "I’m 42 and I'm from the farm. Little butter!"
    words, _ = render(engine, line, Settings(), "text")
    assert [(w["text"], "".join(p["symbol"] for p in w["phones"])) for w in words] == [
        ("I'm", "Im"),
        ("42", "fɔɹɾitu"),
        ("and", "ænd"),
        ("I'm", "Im"),
        ("from", "fɹʌm"),
        ("the", "ðə"),
        ("farm", "fɑɹm"),
        ("Little", "lɪɾəl"),
        ("butter", "bʌɾɚ"),
    ]
    summer, _ = render(engine, "summer of 2026", Settings(), "text")
    assert "".join(p["symbol"] for p in summer[1]["phones"]) == "ʌv"
    raw, _ = render(engine, "ʦʣ Q S", Settings(language="en-gb"))
    assert ["".join(p["symbol"] for p in w["phones"]) for w in raw] == ["tsdz", "O", "s"]
    other, _ = render(engine, "ʦʣ ã", Settings(language="it"))
    assert ["".join(p["symbol"] for p in w["phones"]) for w in other] == ["ʦʣ", "a"]


def test_labels_survive_dictionary_overrides_inline_pauses_and_pass_splits(engine):
    settings = Settings(pronunciations={"New York": "nu jˈɔɹk", "go": "ɡˈO"})
    script = "Go " * 140 + "[see](/sˈi/)[100ms] New York. Go."
    words, result = render(engine, script, settings, "text")
    assert len(result["passes"]) == 3
    assert [w["text"] for w in words] == ["Go"] * 140 + ["see", "New", "York", "Go"]
    assert words[-3]["phones"][0]["start"] - words[-4]["phones"][-1]["end"] >= 0.1
    assert [w.text for w in compile_plan("नमस्ते दुनिया", "text", Settings(language="hi")).words] == [
        "नमस्ते",
        "दुनिया",
    ]


def test_long_contextual_phrases_keep_their_words_across_passes():
    plan = compile_plan(" ".join(["From the 42 people I know"] * 100), "text", Settings())
    assert len(plan.chunks) > 4
    assert [w.phone_count for w in plan.words] == [4, 2, 7, 5, 1, 2] * 100

    # The first half stays separate. The second half contracts in context.
    # The middle word would drift by many phones with a single script-wide scale.
    script = " ".join(["I know"] * 300 + ["from the"] * 300)
    plan = compile_plan(script, "text", Settings())
    assert [w.phone_count for w in plan.words] == [1, 2] * 300 + [4, 2] * 300
