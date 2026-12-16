"""Optional interop test against a sibling FaceCue checkout, with no network downloads."""

import json
import socket
import threading
import time

import pytest

from studio import ROOT
from studio.catalog import MODEL, cached, model_ready, voice_file
from studio.library import Library
from studio.schema import SaveVoice, Settings
from studio.server import create_server

FACECUE = ROOT.parent / "facecue"
EXAMPLE = FACECUE / "examples/kokoro-studio.json"


@pytest.mark.skipif(
    not EXAMPLE.is_file()
    or not (FACECUE / "src/facecue/kokoro_studio.py").is_file()
    or not model_ready()
    or not cached(MODEL, voice_file("af_heart")),
    reason="Requires the FaceCue integration checkout and cached Kokoro starter model.",
)
def test_facecue_build_with_two_voice_revisions(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(FACECUE / "src"))
    from facecue.compiler import build, verify
    from facecue.kokoro_studio import KokoroStudio

    project = json.loads(EXAMPLE.read_bytes())
    path = tmp_path / "project.json"
    root = tmp_path / "studio"
    library = Library(root)
    library.save(SaveVoice(voice_id="narrator", settings=Settings()))
    library.save(
        SaveVoice(
            voice_id="narrator",
            expected_version=1,
            settings=Settings(lead_ms=800, speed=0.88, varispeed=0.98, output_hz=48000, room=0.12),
        )
    )

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        server = create_server(port, root, log_level="warning")
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                assert thread.is_alive() and time.monotonic() < deadline
                time.sleep(0.02)
            client = KokoroStudio(port, timeout=30)
            voices, timing = client.library()
            assert timing and "narrator@2" in voices
            beats = []
            for version in (1, 2):
                project["actors"]["lead"]["studioVoice"] = f"narrator@{version}"
                path.write_text(json.dumps(project), encoding="utf-8")
                manifest = build(path, rebuild=True, kokoro_studio=client)
                output = tmp_path / "out"
                assert verify(output) == manifest
                row = manifest["lines"][0]
                take_id = library.recent(1)[0]["id"]
                assert (output / row["audio"]).read_bytes() == library.read(take_id, "audio.wav")
                clip = json.loads((output / row["clip"]).read_bytes())
                words = clip["words"]
                assert [w["text"] for w in words] == ["Wait", "Is", "that", "our", "train"]
                assert words[1]["start"] - words[0]["end"] >= 0.4199
                assert clip["beats"][0]["time"] == words[3]["start"]
                beats.append(clip["beats"][0]["time"])
            assert beats[1] - beats[0] >= 0.8
        finally:
            server.should_exit = True
            thread.join(10)
            assert not thread.is_alive()
