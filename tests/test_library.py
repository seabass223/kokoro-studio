import json
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest

from studio import engine as engine_module
from studio import jobs as jobs_module
from studio.jobs import QueueFull
from studio.library import Conflict, Library
from studio.mcp import artifacts
from studio.plan import compile_plan
from studio.schema import AuditionRequest, SaveVoice, Settings, SpeechRequest


def wait_for(jobs, uid):
    with jobs.lock:
        assert jobs.lock.wait_for(lambda: jobs.items[uid].state != "working", timeout=12)
        return jobs.status(uid)


def test_base_voices_revisions_and_partial_settings(library):
    assert library.voice("af_heart")["builtin"]
    assert library.voice("jf_alpha")["mode"] == "phonemes"
    assert library.voice("bf_lily")["settings"]["language"] == "en-gb"
    new = SaveVoice(voice_id="Ada", settings=Settings(blend={"af_sarah": 2}, speed=0.92, room=0.2))
    v1 = library.save(new)
    assert v1["version"] == 1 and v1["name"] == "ada"
    with pytest.raises(Conflict):
        library.save(new)
    library.save(SaveVoice(voice_id="ada", settings=Settings(speed=1.1), expected_version=1))
    reloaded = Library(library.root)
    assert reloaded.voice("Ada")["version"] == 2
    assert reloaded.voice("ADA@1") == v1
    assert [v["version"] for v in reloaded.voices() if v["voice_id"] == "ada"] == [2]
    request = SpeechRequest(text="hello", voice_id="ada@1", settings=Settings(room=0))
    resolved, plan, expected = library.resolve(request)
    assert plan is None and expected is None
    assert resolved.settings.room == 0 and resolved.settings.speed == 0.92
    assert resolved.settings.blend == {"af_sarah": 2}
    assert resolved.version == 1
    with pytest.raises(FileNotFoundError):
        library.voice("ada@3")
    with pytest.raises(ValueError):
        library.voice("../escape")


def test_write_conflicts_are_checked_inside_transaction(library):
    voice = SaveVoice(voice_id="alice", settings=Settings())
    library.save(voice)

    def update(_):
        try:
            return library.save(voice.model_copy(update={"expected_version": 1}))["version"]
        except Conflict:
            return None

    with ThreadPoolExecutor(max_workers=4) as pool:
        revisions = list(pool.map(update, range(4)))
    assert revisions.count(2) == 1 and revisions.count(None) == 3


def test_queue_freezes_voice_and_verifies_all_artifacts(jobs, engine, library):
    engine.gate.clear()
    first = jobs.start(SpeechRequest(text="one"), "studio")["jobId"]
    assert engine.entered.wait(5)
    current = SaveVoice(voice_id="ada", settings=Settings(speed=0.84, room=0.3))
    library.save(current)
    second = jobs.start(SpeechRequest(text="two", voice_id="ada", project="Demo"), "mcp")["jobId"]
    assert [j["jobId"] for j in jobs.snapshot()] == [first, second]
    library.save(SaveVoice(voice_id="ada", settings=Settings(speed=1.15), expected_version=1))
    engine.gate.set()
    assert wait_for(jobs, first)["state"] == "completed"
    assert wait_for(jobs, second)["state"] == "completed"
    assert jobs.cancel(second)["state"] == "completed"
    assert [t["id"] for t in library.recent(query="DEMO")] == [second]
    assert [t["id"] for t in library.recent(1, 1)] == [first]
    recipe = library.recipe(second)
    assert recipe["request"]["version"] == 1
    assert recipe["request"]["settings"]["speed"] == 0.84
    assert recipe["plan"]["chunks"][0]["speed"] == 0.84
    assert recipe["source"] == "mcp"
    assert library.read(second, "dry.wav").startswith(b"RIFF")
    with pytest.raises(FileNotFoundError):
        library.read(first, "dry.wav")
    for uid, name in [("../..", "audio.wav"), (first, "../studio.sqlite3")]:
        with pytest.raises(FileNotFoundError):
            library.file(uid, name)
    replay = SpeechRequest(replay_take_id=second, title="Copied")
    fresh = jobs.start(replay, "studio")["jobId"]
    assert wait_for(jobs, fresh)["message"] == "Verified identical replay"
    assert library.recipe(fresh)["replayed_from"] == second
    assert library.recipe(fresh)["request"]["title"] == "Copied"
    for name in ("audio.wav", "dry.wav", "alignment.json"):
        assert library.read(fresh, name) == library.read(second, name)
    engine.salt = b"changed runtime"
    failed = jobs.start(replay, "mcp")["jobId"]
    result = wait_for(jobs, failed)
    assert result["state"] == "failed" and "differs" in result["message"]
    assert not library.file(failed, "audio.wav").exists()
    library.file(second, "recipe.json").write_text(json.dumps({"edited": True}))
    with pytest.raises(ValueError, match="changed"):
        jobs.start(replay, "mcp")


def test_replay_adds_timing_to_a_new_take_without_rewriting_legacy_audio(
    jobs, engine, library, monkeypatch
):
    old = "take_" + "a" * 32
    request, _, _ = library.resolve(SpeechRequest(text="Go home. Go home!"))
    plan = compile_plan(request.text, request.mode, request.settings)
    files, report = engine.render(plan, request.settings, lambda *_: None)
    expected_timing = files.pop("alignment.json")
    report["file_hashes"].pop("alignment.json")
    report["studio_version"] = "1.0.0"
    legacy = Mock(warnings=plan.warnings)
    legacy.model_dump.return_value = plan.model_dump(exclude={"words"})
    summary = library.publish(old, request, legacy, files, report, "studio", None)
    old_recipe = library.read(old, "recipe.json")
    assert "alignment_path" not in summary
    assert len(artifacts(summary, "http://127.0.0.1:7863")) == 2
    with pytest.raises(FileNotFoundError):
        library.read(old, "alignment.json")

    no_speech = Mock(side_effect=AssertionError("Replay must use the frozen script"))
    monkeypatch.setattr("studio.plan.transcribe", no_speech)
    monkeypatch.setattr("studio.words.transcribe", no_speech)
    fresh = jobs.start(SpeechRequest(replay_take_id=old), "mcp")["jobId"]
    assert wait_for(jobs, fresh)["state"] == "completed"
    assert library.read(fresh, "audio.wav") == library.read(old, "audio.wav")
    assert library.read(fresh, "alignment.json") == expected_timing
    assert library.read(old, "recipe.json") == old_recipe
    assert not library.file(old, "alignment.json").exists()

    # Even harmless formatting changes to a previously hashed sidecar must be detected.
    monkeypatch.setattr(engine_module, "alignment_bytes", lambda *args: expected_timing + b"\n")
    failed = jobs.start(SpeechRequest(replay_take_id=fresh), "mcp")["jobId"]
    status = wait_for(jobs, failed)
    assert status["state"] == "failed" and "differs" in status["message"]
    assert not library.file(failed, "audio.wav").exists()


def test_queue_limits_running_cancel_pending_cancel_and_expiry(monkeypatch, jobs, engine):
    monkeypatch.setattr(jobs_module, "MAX_QUEUE", 1)
    engine.gate.clear()
    req = SpeechRequest(text="hI", mode="phonemes")
    first = jobs.start(req, "mcp")["jobId"]
    assert engine.entered.wait(5)
    second = jobs.start(req, "mcp")["jobId"]
    with pytest.raises(QueueFull):
        jobs.start(req, "studio")
    assert jobs.cancel(second)["state"] == "cancelled"
    assert jobs.cancel(first)["phase"] == "cancelling"
    engine.gate.set()
    assert wait_for(jobs, first)["state"] == "cancelled"
    assert not jobs.library.recent()
    bad = jobs.start(SpeechRequest(text="99", mode="phonemes"), "mcp")["jobId"]
    assert wait_for(jobs, bad)["state"] == "failed"
    next_id = jobs.start(req, "studio")["jobId"]
    assert wait_for(jobs, next_id)["progress"] == 1
    with jobs.lock:
        assert jobs.lock.wait_for(lambda: jobs.running is None, timeout=5)
    another = jobs_module.Jobs(Library(jobs.library.root), engine)
    try:
        for uid in (first, second, bad, next_id):
            assert another.status(uid) == jobs.status(uid) == another.cancel(uid)
    finally:
        another.close()
    with jobs.lock:
        jobs.items[next_id].finished -= 4000
        jobs.library.record_status(jobs.items[next_id].status(), -1000)
    with pytest.raises(FileNotFoundError):
        jobs.status(next_id)
    assert jobs.library.take(next_id)["id"] == next_id


def test_auditions_share_one_worker_and_can_be_abandoned_while_waiting(jobs, engine, library):
    engine.gate.clear()
    first = jobs.start(SpeechRequest(text="hˈI", mode="phonemes"), "studio")["jobId"]
    assert engine.entered.wait(5)
    request = AuditionRequest(text="ˈɛ", settings=Settings())
    skipped = jobs.audition(request)
    clip = jobs.audition(request)
    assert skipped.cancel() and not clip.running()
    assert [j["jobId"] for j in jobs.snapshot()] == [first]
    assert list(jobs.items) == [first]
    engine.gate.set()
    assert clip.result(timeout=5).startswith(b"RIFF")
    assert skipped.cancelled()
    assert [item["id"] for item in library.recent()] == [first]
    assert not jobs.snapshot()
