"""Pitch control from anchored text to actual F0, live previews and frozen recipes."""

import base64
import json

import anyio
import numpy as np
import pytest
from mcp import Client

from studio import mcp
from studio.catalog import MODEL, cached, model_ready, voice_file
from studio.engine import Engine, blend_style
from studio.jobs import Jobs
from studio.pitch import PRESETS, PitchSpan, curve, frame_edges, targets
from studio.plan import compile_plan
from studio.schema import PitchCue, SaveVoice, Settings, SpeechRequest

MOON = "kæn ju fˈInd ðə mˈun?"
QUESTION = {"word": "mˈun", "preset": "question"}


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"preset": "tears"},
        {"points": [0]},
        {"points": [0, 7]},
        {"points": [float("nan"), 0]},
        {"points": [0] * 10},
        {"preset": "fall", "points": [0, 1]},
        {"preset": "fall", "strength": 1.1},
        {"preset": "fall", "occurrence": 0},
        {"preset": "fall", "phone_start": 3, "phone_end": 2},
        {"preset": "fall", "phone_end": 1},
        {"preset": "fall", "phone_start": 0},
    ],
)
def test_invalid_curves(bad):
    with pytest.raises(ValueError):
        PitchCue(word="moon", **bad)


def test_anchoring_groups_marks_and_repeated_words():
    script = "[Moon](/mˈun/)[110ms] and [moon](/mˈuːn/)?"
    s = Settings(pitch=[{"word": "MOON", "occurrence": 2, "phone_start": 2, "preset": "emphasis"}])
    plan = compile_plan(script, "text", s)
    assert not plan.warnings
    word = targets(plan, "text")[-1]
    assert word.phones == ["m", "ˈuː", "n"]
    assert word.occurrence == 2
    chunk = plan.chunks[0]
    span = chunk.pitch[0]
    assert chunk.phonemes[span.start : span.end] == "ˈuː"
    assert chunk.pauses[0].ms == 110
    with pytest.raises(ValueError, match="one pitch cue"):
        compile_plan(
            script,
            "text",
            Settings(
                pitch=[{"word": "MOON", "preset": "fall"}, {"word": "moon", "preset": "question"}]
            ),
        )


def test_raw_case_sensitive_split_pass_and_skipped_targets():
    s = Settings(
        pitch=[
            {"word": "fˈInd", "preset": "question", "occurrence": 2},
            {"word": "fˈind", "preset": "fall"},
            {"word": "mˈun", "points": [0, 1, 3], "phone_start": 6},
            {"word": "missing", "preset": "excited"},
        ]
    )
    script = "fˈInd fˈind " + ("ə " * 252) + "fˈInd mˈun?"
    plan = compile_plan(script, "phonemes", s)
    assert len(plan.chunks) == 2
    assert len(plan.warnings) == 2
    for chunk, label in zip(plan.chunks, ["fˈind", "fˈInd"], strict=True):
        [span] = chunk.pitch
        assert chunk.phonemes[span.start : span.end] == label
    assert plan.chunks[1].pitch[0].occurrence == 2
    assert targets(plan, "phonemes")[-1].pass_index == 2


def test_switching_to_phonemes_reanchors_homophones_and_ranges(jobs):
    request = SpeechRequest(
        text="[Luna](/mˈun/). [Moon](/mˈun/)[150ms] and [moon](/mˈun/)?",
        settings=Settings(
            pitch=[
                {"word": "moon", "preset": "fall"},
                {
                    "word": "moon",
                    "occurrence": 2,
                    "phone_start": 2,
                    "phone_end": 3,
                    "points": [0, 1, 4],
                },
            ]
        ),
    )
    text = jobs.preview(request)
    cues = text["phoneme_pitch"]
    assert [c["occurrence"] for c in cues] == [2, 3]
    assert cues[0]["word"] == "mˈun" and cues[0]["phone_start"] is None
    assert cues[1]["phone_start"] == 2 and cues[1]["phone_end"] == 3
    raw = jobs.preview(
        SpeechRequest(text=text["phoneme_script"], mode="phonemes", settings=Settings(pitch=cues))
    )
    assert raw["phoneme_pitch"] == cues
    for original, converted in zip(text["plan"]["chunks"], raw["plan"]["chunks"], strict=True):
        assert original["phonemes"] == converted["phonemes"]
        for a, b in zip(original.get("pitch", []), converted.get("pitch", []), strict=True):
            for name in ("start", "end", "points", "strength"):
                assert a[name] == b[name]


def test_voiced_frames_only_with_logarithmic_blend_and_smooth_boundaries():
    ticks = np.array([5, 8, 5])
    assert frame_edges(ticks).tolist() == [4, 20]
    f = np.array([130.0] * 24, np.float32)
    f[10:12] = 3
    span = PitchSpan(word="ə", occurrence=1, start=0, end=1, points=[6, 6], strength=0.5)
    value = curve(f, frame_edges(ticks), [span])
    assert value.dtype == np.float32 and np.isfinite(value).all()
    assert np.all(value[:4] == 1) and np.all(value[20:] == 1) and np.all(value[10:12] == 1)
    assert value[7] == pytest.approx(2 ** (3 / 12))
    assert 1 < value[4] < value[5] < value[6]
    assert 1 < value[19] < value[18] < value[17]
    assert np.all(curve(f * 0, frame_edges(ticks), [span]) == 1)
    span.strength = 0
    assert np.all(curve(f, frame_edges(ticks), [span]) == 1)


def test_agent_discovers_and_auditions_pitch(jobs, engine, monkeypatch):
    async def run():
        async with Client(mcp.build(jobs, "http://127.0.0.1:7863")) as client:
            tools = {t.name: t for t in (await client.list_tools()).tools}
            for name in ("pitch_guide", "audition_speech"):
                assert "model" in tools[name].meta["ui"]["visibility"]
            assert "pitch_guide" in tools["generate_speech"].description
            guide = (await client.call_tool("pitch_guide", {})).structured_content
            assert set(guide["presets"]) == set(PRESETS)
            assert not engine.entered.is_set()
            for example in guide["examples"]:
                payload = {k: v for k, v in example.items() if k != "intent"}
                res = await client.call_tool("preview_speech", payload)
                assert not res.is_error, res
                assert any(c.get("pitch") for c in res.structured_content["plan"]["chunks"])
            args = {
                "text": "mˈun.\n" + MOON,
                "mode": "phonemes",
                "voice_id": "reader",
                "settings": {"pitch": [{**QUESTION, "occurrence": 2}]},
            }
            plan = await client.call_tool("preview_speech", args)
            assert plan.structured_content["pitch_targets"][-1]["phones"] == ["m", "ˈu", "n"]
            assert plan.structured_content["plan"]["chunks"][1]["pitch"][0]["word"] == "mˈun"
            assert not engine.entered.is_set()
            res = await client.call_tool("pitch_guide", {**args, "pass_index": 2})
            assert not res.is_error, res
            assert res.structured_content["trace"]["pass_index"] == 2
            assert res.structured_content["trace"]["targets"][-1]["occurrence"] == 2
            clip = await client.call_tool("audition_speech", {**args, "pass_index": 2})
            assert not clip.is_error and base64.b64decode(clip.content[0].data).startswith(b"RIFF")
            for tool in ("pitch_guide", "audition_speech"):
                bad = await client.call_tool(tool, {**args, "pass_index": 3})
                assert bad.is_error and "Choose a pass" in bad.structured_content["error"]["message"]
            assert not jobs.snapshot() and not jobs.items and not jobs.library.recent()

    def trace(chunk, settings):
        assert chunk.speed == 1.05 and chunk.pitch[0].occurrence == 2
        return {"edges": [1, 2]}

    monkeypatch.setattr(engine, "pitch_trace", trace)
    anyio.run(run)


@pytest.mark.skipif(
    not model_ready() or not cached(MODEL, voice_file("af_heart")), reason="Kokoro not cached"
)
def test_real_pitch_preview_generation_and_frozen_replay(library, monkeypatch):
    engine = Engine()
    req = SpeechRequest(text=MOON, mode="phonemes", settings=Settings(pitch=[QUESTION]))
    params, _, _ = library.resolve(req)
    s = params.settings
    plan = compile_plan(MOON, "phonemes", s)
    chunk = plan.chunks[0]
    trace = engine.pitch_trace(chunk, s)
    natural = np.array(trace["natural_hz"])
    edited = np.array(trace["edited_hz"])
    [span] = chunk.pitch
    start, end = trace["edges"][span.start], trace["edges"][span.end]
    voiced = np.flatnonzero(natural[start:end] >= trace["voiced_hz"]) + start
    assert np.array_equal(natural[:start], edited[:start])
    assert np.array_equal(natural[end:], edited[end:])
    assert edited[voiced[-3]] > edited[voiced[4]] * 1.12
    plain = compile_plan(MOON, "phonemes", Settings())
    style = blend_style(s.ratios, len(chunk.phonemes))
    x, d = engine.model.infer(chunk, style)
    x0, d0 = engine.model.infer(plain.chunks[0], style)
    assert np.array_equal(d, d0) and x.shape == x0.shape and not np.array_equal(x, x0)
    no_op = compile_plan(MOON, "phonemes", Settings(pitch=[{**QUESTION, "strength": 0}]))
    assert np.array_equal(engine.model.infer(no_op.chunks[0], style)[0], x0)
    jobs = Jobs(library, engine)
    try:

        async def run():
            async with Client(mcp.build(jobs, "http://127.0.0.1:7863")) as client:
                args = req.model_dump(exclude_unset=True)
                preview = await client.call_tool("audition_speech", args)
                assert not preview.is_error and not library.recent()
                audio = base64.b64decode(preview.content[0].data)
                start = await client.call_tool("generate_speech", args)
                key = start.structured_content["jobId"]
                with anyio.fail_after(30):
                    while jobs.status(key)["state"] == "working":
                        await anyio.sleep(0.05)
                assert jobs.status(key)["state"] == "completed"
                assert audio == library.read(key, "audio.wav")
                assert len(json.loads(library.read(key, "alignment.json"))["words"]) == 5
                return key

        uid = anyio.run(run)
        saved = library.save(SaveVoice(voice_id="curious", from_take_id=uid))
        assert saved["settings"]["pitch"][0]["preset"] == "question"
        inherited, _, _ = library.resolve(SpeechRequest(text=MOON, voice_id="curious"))
        assert len(inherited.settings.pitch) == 1
        reset, _, _ = library.resolve(
            SpeechRequest(text=MOON, voice_id="curious", settings=Settings(pitch=[]))
        )
        assert not reset.settings.pitch
        monkeypatch.setitem(PRESETS["question"], "points", [0, -4])
        frozen, replay, expected = library.resolve(SpeechRequest(replay_take_id=uid))
        files, report = engine.render(replay, frozen.settings, lambda *_: None)
        assert report["file_hashes"] == expected
        assert files["audio.wav"] == library.read(uid, "audio.wav")
    finally:
        jobs.close()
