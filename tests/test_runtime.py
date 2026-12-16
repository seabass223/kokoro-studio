"""The launcher shares one process. Model code never redirects the user's Hugging Face cache."""

import os
import sys
from importlib.metadata import PackageNotFoundError
from pathlib import Path

import pytest

from studio import catalog, cli, engine
from studio.server import Activity


@pytest.mark.parametrize(
    ("script", "expected"),
    [
        (
            'raise PermissionError("Cannot read espeakng_loader")',
            "PermissionError: Cannot read espeakng_loader",
        ),
        ("raise SystemExit(7)", "exited with code 7"),
    ],
)
def test_launcher_reports_only_the_current_failure(tmp_path, monkeypatch, script, expected):
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "_running", lambda url: False)
    monkeypatch.setattr(sys, "argv", ["studio.py", "launch"])
    (tmp_path / "studio.py").write_text(script, encoding="utf-8")
    ui = tmp_path / "frontend/dist/index.html"
    ui.parent.mkdir(parents=True)
    ui.touch()
    log = tmp_path / "logs/studio.log"
    log.parent.mkdir()
    log.write_text("Previous error\n", encoding="utf-8")

    with pytest.raises(SystemExit) as failure:
        cli.main()
    message = str(failure.value)
    assert expected in message and str(log) in message
    assert "Previous error" not in message and "Traceback" not in message


@pytest.mark.parametrize("failure", [PermissionError, PackageNotFoundError, None])
def test_inaccessible_espeak_metadata_does_not_block_recipes(monkeypatch, failure):
    def read_version(name):
        if name == "espeakng-loader":
            if failure is None:
                return None
            raise failure(name)
        return "1.0"

    monkeypatch.setattr(engine, "version", read_version)
    assert engine._package_versions() == {
        "onnxruntime": "1.0",
        "numpy": "1.0",
        "scipy": "1.0",
        "espeakng-loader": "unavailable",
    }


@pytest.mark.skipif(os.name != "nt", reason="Windows devstore layout")
def test_missing_preset_cannot_download_to_the_system_drive(monkeypatch):
    monkeypatch.setattr(catalog, "HF_HUB_CACHE", "C:\\not-devstore")
    downloads = []
    monkeypatch.setattr(catalog, "cached", lambda *_: False)
    monkeypatch.setattr(catalog, "hf_hub_download", lambda *a, **k: downloads.append(True))
    with pytest.raises(RuntimeError, match="download blocked"):
        catalog.asset(catalog.MODEL, "voices/unused-missing.bin")
    assert not downloads


def test_cache_hit_never_needs_network_or_explicit_cache_dir(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(catalog, "cached", lambda *_: True)
    monkeypatch.setattr(
        catalog,
        "check_download_location",
        lambda: pytest.fail("Cache hits must support read-only access"),
    )

    def record(repo, file, **kw):
        calls.append((repo, file, kw))
        return tmp_path / file

    monkeypatch.setattr(catalog, "hf_hub_download", record)
    assert catalog.asset(catalog.CONFIG, "cached-check.json") == Path(tmp_path / "cached-check.json")
    assert calls == [
        (
            catalog.CONFIG,
            "cached-check.json",
            {"revision": catalog.REVISIONS[catalog.CONFIG], "token": False, "local_files_only": True},
        )
    ]


def test_idle_service_does_not_abandon_active_jobs_or_client_requests(jobs, engine):
    from studio.schema import SpeechRequest

    activity = Activity(last=0, requests=1)
    assert not activity.expired(10, jobs)
    activity.requests = 0
    engine.gate.clear()
    jobs.start(SpeechRequest(text="Keep working."), "mcp")
    assert engine.entered.wait(5)
    activity.last -= 3600
    assert not activity.expired(10, jobs)
    engine.gate.set()
    with jobs.lock:
        assert jobs.lock.wait_for(lambda: not jobs.snapshot(), timeout=5)
    assert not activity.expired(10, jobs)
    activity.last -= 11
    assert activity.expired(10, jobs)
