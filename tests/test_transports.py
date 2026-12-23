import base64
import hashlib
import io
import json
import sys
import wave
from unittest.mock import Mock

import anyio
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp.client.extension import advertise

from studio import cli, mcp, phonetics
from studio import engine as engine_module
from studio.jobs import PROFILE
from studio.server import create_app

URL = "http://127.0.0.1:17862"


@pytest.fixture
def api(tmp_path, engine):
    app = create_app(17862, tmp_path, engine=engine)
    with TestClient(app, base_url=URL) as client:
        yield client


def test_studio_handles_unreadable_espeak(api, monkeypatch, tmp_path):
    (tmp_path / "espeakng_loader.py").write_text(
        'raise PermissionError(13, "Permission denied", __file__)', encoding="utf-8"
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.delitem(sys.modules, "espeakng_loader", raising=False)
    # Simulate a cold start even when another test has already loaded the native library.
    monkeypatch.setattr(phonetics, "_library", phonetics._library.__wrapped__)
    phonetics.transcribe.cache_clear()

    assert api.get("/api/health").status_code == 200
    assert api.get("/api/studio").status_code == 200
    preview = api.post("/api/preview", json={"text": "Hello"})
    assert preview.status_code == 503
    detail = preview.json()["detail"]
    assert "eSpeak NG" in detail and "Permission denied" in detail and "Install.cmd" in detail
    raw = api.post("/api/preview", json={"text": "həlˈO", "mode": "phonemes"})
    assert raw.json()["phoneme_script"] == "həlˈO"

    monkeypatch.setattr(sys, "argv", ["studio.py", "check"])
    with pytest.raises(SystemExit, match="eSpeak NG"):
        cli.main()


def test_request_validation_and_loopback_only(api):
    assert api.get("/api/health").json()["app"] == "kokoro-studio"
    assert api.get("/api/health").json()["alignment"] is True
    assert api.get("/api/studio").json()["mcp_url"] == URL + "/mcp"
    assert api.get("/api/health", headers={"Host": "other.example"}).status_code == 403
    assert (
        api.post(
            "/api/jobs", json={"text": "test"}, headers={"Origin": "https://other.example"}
        ).status_code
        == 403
    )
    assert api.post("/api/jobs", content="{}").status_code == 415
    assert api.post("/api/jobs", json={"text": "hi", "settings": {"bad": True}}).status_code == 422
    assert api.post("/api/preview", json={"text": "hi", "settings": {"blend": {}}}).status_code == 422
    assert api.post("/api/preview", json={"text": "[]"}).status_code == 400
    assert api.get("/api/voices/notfound").status_code == 404
    assert api.get("/api/takes/notfound/recipe.json").status_code == 404
    assert api.get("/api/takes/notfound/alignment.json").status_code == 404
    assert api.get("/api/takes/notfound/other").status_code == 404
    assert api.get("/api/jobs/expired").status_code == 404
    assert api.get("/api/state").json()["latest"] is None


def test_audition_uses_live_mix_but_never_publishes(api, engine, monkeypatch, tmp_path):
    assert api.get("/api/health").json()["audition"]
    jobs = api.app.state.jobs
    for method in ("publish", "record_status"):
        monkeypatch.setattr(jobs.library, method, Mock(side_effect=AssertionError(method)))
    monkeypatch.setattr(engine_module, "alignment_bytes", Mock(side_effect=AssertionError("sidecar")))
    style = Mock(wraps=engine_module.blend_style)
    monkeypatch.setattr(engine_module, "blend_style", style)
    infer = Mock(wraps=engine.infer)
    monkeypatch.setattr(engine, "infer", infer)
    before = set(tmp_path.rglob("*"))
    body = {
        "text": "ʃˈɪp",
        "settings": {
            "blend": {"af_bella": 3, "af_sarah": 1},
            "style_row": 22,
            "speed": 1.2,
            "sentence_speeds": [0.96],
            "lead_ms": 2000,
            "tail_ms": 3000,
            "room": 0.2,
            "output_hz": 48000,
        },
    }
    response = api.post("/api/audition", json=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content)) as wav:
        assert wav.getnchannels() == 2 and wav.getframerate() == 48000
        assert 0 < wav.getnframes() < 48000
    style.assert_called_once_with({"af_bella": 0.75, "af_sarah": 0.25}, 22)
    chunk = infer.call_args.args[0]
    assert chunk.phonemes == "ʃˈɪp" and chunk.speed == 0.96
    body.update(text="ship", mode="text")
    body["settings"].update(pronunciations={"ship": "ʃˈip"})
    assert api.post("/api/audition", json=body).is_success
    assert infer.call_args.args[0].phonemes == "ʃˈip"
    assert not jobs.items and not jobs.snapshot()
    assert set(tmp_path.rglob("*")) == before
    assert api.get("/api/takes").json() == []
    assert api.get("/api/state").json()["latest"] is None


def test_audition_rejects_bad_or_excessive_excerpts_before_inference(api, engine):
    for text in ("g", "ˈ", "ʃ[10000ms] ə[1ms]", "s " * 256, "ɑ\n" * 9):
        r = api.post("/api/audition", json={"text": text, "settings": {}})
        assert r.status_code == 400, text
    for patch in ({"text": ""}, {"settings": {"speed": -1}}, {"replay_take_id": "take_" + "0" * 32}):
        body = {"text": "ə", "settings": {}, **patch}
        assert api.post("/api/audition", json=body).status_code == 422
    assert not engine.entered.is_set()
    assert api.post("/api/audition", json={"text": "ə", "settings": {}}).content.startswith(b"RIFF")
    assert not api.app.state.jobs.items


def test_ui_uses_same_revision_and_recipe_for_headless_replay(api):
    up = {
        "voice_id": "ann",
        "name": "Anne",
        "settings": {"blend": {"af_bella": 99, "af_heart": 1}, "speed": 1.2},
    }
    assert api.post("/api/voices", json=up).json()["version"] == 1
    assert api.post("/api/voices", json=up).status_code == 409
    assert api.get("/api/voices/ann@1").json()["name"] == "Anne"
    body = {"voice_id": "ann", "text": "Test[180ms] this.", "settings": {"room": 0.18}}
    preview = api.post("/api/preview", json=body).json()
    assert preview["ratios"]["af_bella"] == 0.99
    assert preview["plan"]["chunks"][0]["speed"] == 1.2
    start = api.post("/api/jobs", json=body)
    assert start.status_code == 202
    uid = start.json()["jobId"]
    jobs = api.app.state.jobs
    with jobs.lock:
        assert jobs.lock.wait_for(lambda: jobs.status(uid)["state"] != "working", timeout=5)
    assert api.get("/api/jobs/" + uid).json()["state"] == "completed"
    assert api.get("/api/state").json()["latest"] == uid
    base = "/api/takes/" + uid
    take = api.get(base).json()
    assert take["id"] == uid and take["channels"] == 2
    assert api.get("/api/takes?query=ANNE").json() == [take]
    wav = api.get(base + "/audio.wav")
    assert wav.content.startswith(b"RIFF") and wav.headers["Content-Type"] == "audio/wav"
    assert api.get(base + "/dry.wav", headers={"Range": "bytes=0-3"}).content == b"RIFF"
    recipe = api.get(base + "/recipe.json").json()
    assert recipe["plan"] == preview["plan"]
    alignment = api.get(base + "/alignment.json")
    assert alignment.headers["Content-Type"] == "application/json"
    assert [w["text"] for w in alignment.json()["words"]] == ["Test", "this"]
    assert alignment.json()["alphabet"] == "kokoro"
    assert take["alignment_size"] == len(alignment.content)
    assert hashlib.sha256(alignment.content).hexdigest() == take["alignment_sha256"]
    assert recipe["render"]["file_hashes"]["alignment.json"] == take["alignment_sha256"]
    jobs.library.file(uid, "alignment.json").write_bytes(b"{}")
    assert api.get(base + "/alignment.json").status_code == 400
    assert api.get(base + "/studio.sqlite3").status_code == 404
    assert api.post("/api/jobs/" + uid + "/cancel", json={}).json()["state"] == "completed"


def test_mcp_voices_validation_and_resources(jobs):
    async def exercise():
        async with Client(mcp.build(jobs, URL)) as client:

            async def call(name, args=None):
                result = await client.call_tool(name, args or {})
                assert not result.is_error, result.content
                return result.structured_content

            for args in (
                {},
                {"text": "hello", "speed": 0.9},
                {"text": "hello", "settings": {"speed": -1}},
                {"text": "hello", "voice_id": "nope"},
            ):
                assert (await client.call_tool("generate_speech", args)).is_error
            assert (await client.call_tool("job_status", {"jobId": "fake"})).is_error
            voices = await call("list_voices")
            assert len(voices["base_voices"]) == 54
            assert voices["alignment"] is True
            assert (await call("get_voice", {"voice_id": "reader@1"}))["settings"]["varispeed"] == 0.98
            saved = await call(
                "save_voice", {"voice_id": "dawn", "settings": {"speed": 1.05, "room": 0.24}}
            )
            assert saved["version"] == 1
            params = {"voice_id": "dawn", "text": "A new day.", "settings": {"speed": 0.9}}
            preview = await call("preview_speech", params)
            assert preview["request"]["settings"]["room"] == 0.24
            assert preview["plan"]["chunks"][0]["speed"] == 0.9
            handle = await call("generate_speech", params)
            uid = handle["jobId"]
            with anyio.fail_after(10):
                while True:
                    status = await call(handle["statusTool"], {"jobId": uid, "waitMs": 1000})
                    if status["state"] != "working":
                        break
            assert status["state"] == "completed", status
            result = await client.call_tool(handle["resultTool"], {"jobId": uid, "inline": True})
            assert any(c.type == "audio" for c in result.content)
            assert result.structured_content == await call("get_take", {"take_id": uid})
            copied = await call("save_voice", {"voice_id": "dawn-two", "from_take_id": uid})
            assert copied["sample_text"] == params["text"]
            assert copied["settings"] == preview["request"]["settings"]
            assert (
                await client.call_tool(
                    "save_voice", {"from_take_id": uid, "settings": {}, "voice_id": "conflict"}
                )
            ).is_error
            respeed = await call(
                "preview_speech",
                {"voice_id": "reader", "text": "First. Second.", "settings": {"speed": 1.14}},
            )
            assert [c["speed"] for c in respeed["plan"]["chunks"]] == [1.14, 1.14]
            files = result.structured_content["artifacts"]
            assert [f["role"] for f in files] == ["primary", "auxiliary", "auxiliary", "auxiliary"]
            documents = {}
            for artifact in files:
                data = (await client.read_resource(artifact["uri"])).contents[0]
                content = data.text.encode() if hasattr(data, "text") else base64.b64decode(data.blob)
                assert hashlib.sha256(content).hexdigest() == artifact["sha256"]
                assert len(content) == artifact["size"]
                if artifact["mimeType"] == "application/json":
                    name = artifact["uri"].rsplit("/", 1)[1]
                    assert artifact["uri"] == f"kokoro://takes/{uid}/{name}"
                    assert artifact["url"] == f"{URL}/api/takes/{uid}/{name}"
                    documents[name] = json.loads(content)
            assert documents["recipe.json"]["plan"] == preview["plan"]
            assert [w["text"] for w in documents["alignment.json"]["words"]] == ["A", "new", "day"]
            assert (
                documents["recipe.json"]["render"]["file_hashes"]["alignment.json"]
                == result.structured_content["data"]["take"]["alignment_sha256"]
            )
            assert (await call("list_takes", {"query": "dawn"}))["takes"][0]["id"] == uid

    anyio.run(exercise)


def test_mcp_apps_and_jobs_discovery(jobs, engine):
    async def exercise():
        apps = advertise("io.modelcontextprotocol/ui", {"mimeTypes": ["text/html;profile=mcp-app"]})
        async with Client(mcp.build(jobs, URL), extensions=[apps]) as client:
            discovered = {t.name: t for t in (await client.list_tools()).tools}
            assert set(discovered) == mcp.ARGUMENTS.keys()
            start = discovered["generate_speech"]
            assert start.meta["ui"]["resourceUri"] == mcp.UI_URI
            assert start.meta[PROFILE]["resultTool"] == "job_result"
            assert discovered["job_cancel"].meta[PROFILE]["role"] == "cancel"
            assert discovered["audition_phonemes"].meta["ui"]["visibility"] == ["app"]
            clip = await client.call_tool("audition_phonemes", {"text": "ɹˈɛd", "settings": {}})
            assert not clip.is_error and clip.content[0].type == "audio"
            assert base64.b64decode(clip.content[0].data).startswith(b"RIFF")
            assert jobs.snapshot() == [] and not jobs.items and not jobs.library.recent()
            engine.entered.clear()
            if mcp.UI_FILE.exists():
                view = (await client.read_resource(mcp.UI_URI)).contents[0]
                assert view.mime_type == "text/html;profile=mcp-app"
                assert "<script" in view.text and 'src="/assets/' not in view.text
            form = await client.call_tool(
                "generate_speech", {"voice_id": "reader", "settings": {"speed": 0.86}}
            )
            assert form.structured_content["state"] == "input_required"
            assert form.structured_content["draft"] == {
                "voice_id": "reader",
                "settings": {"speed": 0.86, "sentence_speeds": []},
            }
            assert jobs.snapshot() == []
            engine.gate.clear()
            start = await client.call_tool("generate_speech", {"text": "Cancel this."})
            job = {"jobId": start.structured_content["jobId"]}
            with anyio.fail_after(10):
                while not engine.entered.is_set():
                    await anyio.sleep(0.01)
            pending = await client.call_tool("job_result", job)
            assert pending.is_error and pending.structured_content["error"]["code"] == "not_ready"
            cancel = await client.call_tool("job_cancel", job)
            assert cancel.structured_content["phase"] == "cancelling"
            engine.gate.set()
            with anyio.fail_after(10):
                while (await client.call_tool("job_status", job)).structured_content[
                    "state"
                ] == "working":
                    await anyio.sleep(0.01)
            assert (await client.call_tool("job_result", job)).is_error
            assert not jobs.library.recent()

    anyio.run(exercise)
