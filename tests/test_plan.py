from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest
from pydantic import ValidationError

from studio import ROOT, engine
from studio.catalog import VOICES
from studio.phonetics import transcribe
from studio.plan import compile_plan
from studio.schema import SaveVoice, Settings, SpeechRequest, Voice


def test_reader_script_exact_phonemes_and_delivery():
    sample = Voice.model_validate_json((ROOT / "examples/reader.json").read_bytes())
    plan = compile_plan(sample.sample_text, sample.mode, sample.settings)
    assert not plan.warnings
    first, second = plan.chunks
    assert first.phonemes.endswith(".") and second.phonemes.endswith("?")
    assert (first.speed, second.speed) == (0.95, 1.05)
    assert [(m.after, m.ms) for c in plan.chunks for m in c.pauses] == [("up", 180)]
    assert sample.settings.ratios == {"af_heart": 0.6, "af_sarah": 0.25, "af_bella": 0.15}


def test_blend_vector_uses_one_based_rows_and_relative_weights(monkeypatch):
    rng = np.random.default_rng(42)
    banks = {k: rng.normal(size=(510, 256)).astype("f4") for k in ["af_heart", "af_sarah", "af_bella"]}
    monkeypatch.setattr(engine, "style_bank", banks.__getitem__)
    settings = Settings(blend={"af_bella": 15, "am_michael": 0, "af_heart": 60, "af_sarah": 25})
    assert tuple(settings.ratios) == ("af_heart", "af_sarah", "af_bella")
    expected = (
        banks["af_heart"][509] * 0.6 + banks["af_sarah"][509] * 0.25 + banks["af_bella"][509] * 0.15
    )
    actual = engine.blend_style(settings.ratios, 510)
    assert actual.dtype == np.float32
    np.testing.assert_array_equal(actual, expected[None, :])
    scaled = Settings(blend={"af_heart": 12, "af_sarah": 5, "af_bella": 3})
    np.testing.assert_array_equal(engine.blend_style(scaled.ratios, 510), actual)
    with pytest.raises(ValueError):
        engine.blend_style(settings.ratios, 0)
    assert len(VOICES) == 54


@pytest.mark.parametrize(
    "invalid",
    [
        {"blend": {}},
        {"blend": {"af_heart": 0}},
        {"blend": {"af_heart": float("nan")}},
        {"blend": {"af_bella": -1}},
        {"blend": {"fake": 1}},
        {"speed": 2.5},
        {"speed": True},
        {"style_row": 0},
        {"room": 0.0, "gain_db": 50},
        {"output_hz": 44100},
        {"pauses": [{"after": "you", "ms": 1, "anchor_ms": 33}]},
        {"pauses": [{"after": "you", "ms": 0}]},
        {"pauses": [{"after": "you", "ms": 1}, {"after": "You", "ms": 2}]},
        {"pronunciations": {"a": "ˈ"}},
        {"pronunciations": {"hello": "g"}},
        {"pronunciations": {"I’d": "Id", "I'd": "ˈId"}},
        {"temmpo": 0.9},
    ],
)
def test_settings_validation(invalid):
    with pytest.raises(ValidationError):
        Settings.model_validate(invalid)


def test_invalid_start_or_identifier():
    with pytest.raises(ValidationError):
        SpeechRequest(text=" ")
    with pytest.raises(ValidationError):
        SpeechRequest(text="hello", replay_take_id="take_" + "f" * 32)
    for name in ["af_heart", "../escape", "@1", "-bad", "bad name", ""]:
        with pytest.raises(ValidationError):
            SaveVoice(voice_id=name, settings=Settings())


def test_word_boundaries_precedence_case_and_occurrence():
    s = Settings(
        pronunciations={"it": "ɪt", "I'd": "Id", "does": "dʌz", "to": "tə", "sit": "sɪt"},
        pauses=[
            {"after": "it", "occurrence": 2, "ms": 110},
            {"after": "does", "ms": 100},
            {"after": "missing", "ms": 150},
        ],
        speed=0.8,
        sentence_speeds=[None, 1.1],
    )
    plan = compile_plan("Sit it. IT does[240ms], I’d [to](/tu/).", "text", s)
    a, b = plan.chunks
    assert (a.speed, b.speed) == (0.8, 1.1)
    assert a.phonemes == "sɪt ɪt."
    assert b.phonemes == "ɪt dʌz, Id tu."
    assert [(m.position, m.ms) for m in b.pauses] == [(2, 110), (6, 240)]
    assert any("absent" in w for w in plan.warnings)
    assert any("Inline" in w for w in plan.warnings)


def test_inline_pause_after_punctuation_replaces_word_cue():
    s = Settings(pauses=[{"after": "wait", "ms": 155}])
    plan = compile_plan("Wait,[90ms] please.", "text", s)
    assert [mark.ms for mark in plan.chunks[0].pauses] == [90]
    assert any("Inline" in warning for warning in plan.warnings)
    with pytest.raises(ValueError, match="anchor_source_sha256"):
        compile_plan("wAt[125ms@300ms]", "phonemes", s)


def test_phrase_override_no_internal_pause():
    s = Settings(pronunciations={"it": "ɪt", "it does": "ɪt dʌz"})
    assert compile_plan("it does", "text", s).chunks[0].phonemes == "ɪt dʌz"
    with pytest.raises(ValueError, match="inside a pronunciation"):
        compile_plan(
            "it does",
            "text",
            Settings(pronunciations=s.pronunciations, pauses=[{"after": "it", "ms": 100}]),
        )


def test_raw_phones_preserve_explicit_stress_and_line_speed():
    s = Settings(pronunciations={"me": "mi"}, sentence_speeds=[0.99, 0.85])
    p = compile_plan("həlˈO[230ms] ðɛɹ. mˌi.\n ˈId tˌu.", "phonemes", s)
    assert len(p.chunks) == 2 and p.warnings
    a, b = p.chunks
    assert a.phonemes == "həlˈO ðɛɹ. mˌi." and a.pauses[0].position == 5
    assert b.phonemes == "ˈId tˌu." and b.speed == 0.85


def test_long_script_preserves_every_word_without_extra_sentence_breaks():
    words = ["kˈOkəɹO"] * 130
    script = " ".join(words) + "[24ms]\nɹɪpˈit."
    p = compile_plan(script, "phonemes", Settings(sentence_speeds=[0.9, 1.05]))
    assert len(p.chunks) >= 3
    assert all(len(c.phonemes) <= 510 and c.sentence == 1 and c.speed == 0.9 for c in p.chunks[:-1])
    assert " ".join(c.phonemes for c in p.chunks[:-1]).split() == words
    assert sum(len(c.pauses) for c in p.chunks) == 1
    assert p.chunks[-2].pauses[0].position == len(p.chunks[-2].phonemes)
    assert p.chunks[-1].speed == 1.05


@pytest.mark.parametrize(
    "script,mode",
    [
        ("[200ms] hi", "text"),
        ("no[0ms]", "text"),
        ("no[20ms][20ms]", "text"),
        ("no[10001ms]", "text"),
        ("no[500]", "text"),
        ("bad [word](/name)", "text"),
        ("[hi](/hI/)", "phonemes"),
        ("x" * 511, "phonemes"),
        ("ˈ", "phonemes"),
        ("a\n" * 257, "phonemes"),
        ("a[10000ms] " * 13, "phonemes"),
    ],
)
def test_invalid_scripts_fail_early(script, mode):
    with pytest.raises(ValueError):
        compile_plan(script, mode, Settings())


def test_transcription_does_not_leak_languages_between_threads():
    samples = [
        ("Hello world", "en-us"),
        ("New York", "en-gb"),
        ("Hola mundo", "es"),
        ("Bonjour tout le monde", "fr-fr"),
        ("नमस्ते दुनिया", "hi"),
        ("Olá, mundo", "pt-br"),
        ("Ciao mondo", "it"),
    ]
    expected = [transcribe(*s) for s in samples]
    transcribe.cache_clear()
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(lambda item: transcribe(*item), samples * 4))
    assert results == expected * 4
    assert len(set(results)) == len(samples)
    assert len(compile_plan("Dr. Smith has 1.2 units. Hello!", "text", Settings()).chunks) == 2
    with pytest.raises(ValueError, match="phonemes mode"):
        compile_plan("こんにちは", "text", Settings(language="ja"))
