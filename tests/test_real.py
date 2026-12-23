"""End-to-end inference on the pinned CPU graph. Never initiate downloads during a test."""

import json

import pytest

from studio import ROOT
from studio.catalog import MODEL, cached, model_ready, voice_file
from studio.engine import Engine
from studio.plan import compile_plan
from studio.schema import SpeechRequest


@pytest.mark.skipif(
    not model_ready()
    or not all(cached(MODEL, voice_file(v)) for v in ("af_heart", "af_sarah", "af_bella")),
    reason="Run studio.py fetch to cache model and starter voices.",
)
def test_demo_full_render_and_replay(library):
    req = SpeechRequest.model_validate_json((ROOT / "examples/demo.json").read_bytes())
    resolved, _, _ = library.resolve(req)
    plan = compile_plan(resolved.text, resolved.mode, resolved.settings)
    engine = Engine()
    events = []

    def record(phase, pct, label):
        events.append(phase)

    audio, result = engine.render(plan, resolved.settings, record)
    assert events.count("synthesizing") == 2
    assert len(result["passes"]) == 2
    assert len(result["source_sha256"]) == 64
    assert result["audio"]["channels"] == 2
    raw = compile_plan(plan.phoneme_script(), "phonemes", resolved.settings)
    # The preview path must produce the identical mix for identical inputs.
    assert engine.audition(raw, resolved.settings) == audio["audio.wav"]
    raw_audio, _ = engine.render(raw, resolved.settings, record)
    for name in ("audio.wav", "dry.wav"):
        assert raw_audio[name] == audio[name]
    words = json.loads(audio["alignment.json"])["words"]
    raw_words = json.loads(raw_audio["alignment.json"])["words"]
    assert [word["phones"] for word in raw_words] == [word["phones"] for word in words]
    assert [w["text"] for w in words] == [w.strip(".,?") for w in req.text.split()]
    for part in result["passes"]:
        for cue in part["pauses"]:
            start = cue["sample"] / resolved.settings.output_hz
            end = (cue["sample"] + cue["samples"]) / resolved.settings.output_hz
            assert all(
                p["end"] <= round(start, 6) or p["start"] >= round(end, 6)
                for w in words
                for p in w["phones"]
            )
    uid = "take_" + "a" * 32
    library.publish(uid, resolved, plan, audio, result, "mcp", None)
    saved, compiled, expected = library.resolve(SpeechRequest(replay_take_id=uid))
    rerender, report = engine.render(compiled, saved.settings, record)
    assert audio == rerender and expected == report["file_hashes"]
    new_script = compile_plan("Wake up. Good morning.", "text", resolved.settings)
    _, changed = engine.render(new_script, resolved.settings, record)
    cues = [m for p in changed["passes"] for m in p["pauses"]]
    assert [m["after"] for m in cues] == ["up"]
    assert all(not m["measured"] for m in cues)
