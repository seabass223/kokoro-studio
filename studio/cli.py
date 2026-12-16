"""Windows launcher, headless server, offline preparation and stdio entry point."""

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

from . import ROOT

HOST = "127.0.0.1"


def _running(url):
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=1.5) as reply:
            if json.load(reply).get("app") == "kokoro-studio":
                return True
    except (urllib.error.HTTPError, ValueError):
        pass
    except OSError:
        return False
    raise RuntimeError(f"{url} is busy. Set KOKORO_PORT to another port.")


def _startup_log_line(log: Path, start: int) -> str:
    """Show the last line from this launch without reading an entire shared log."""
    try:
        with log.open("rb") as stream:
            end = stream.seek(0, os.SEEK_END)
            stream.seek(max(start, end - 4096))
            lines = stream.read(4096).decode("utf-8", "replace").rstrip().splitlines()
    except OSError:
        return ""
    return lines[-1][:512] if lines else ""


def ensure(port: int, idle_seconds=600):
    url = f"http://{HOST}:{port}"
    if _running(url):
        return url
    log = ROOT / "logs" / "studio.log"
    log.parent.mkdir(exist_ok=True)
    options = {}
    if os.name == "nt":
        options["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        options["start_new_session"] = True
    with log.open("a", encoding="utf8") as stream:
        log_start = stream.tell()
        child = subprocess.Popen(
            [
                sys.executable,
                "-X",
                "utf8",
                str(ROOT / "studio.py"),
                "serve",
                "--port",
                str(port),
                "--idle-seconds",
                str(idle_seconds),
            ],
            cwd=ROOT,
            stdin=subprocess.DEVNULL,
            stdout=stream,
            stderr=stream,
            close_fds=True,
            **options,
        )
    deadline = time.monotonic() + 60
    reason = "The server did not respond within 60 seconds."
    while time.monotonic() < deadline:
        if _running(url):
            return url
        if (code := child.poll()) is not None:
            reason = f"The server exited with code {code}."
            if detail := _startup_log_line(log, log_start):
                reason += f"\n{detail}"
            break
        time.sleep(0.25)
    raise RuntimeError(f"Could not start Kokoro Studio. {reason}\nSee {log}.")


def open_window(url: str):
    if os.name == "nt":
        for program in (
            "Microsoft/Edge/Application/msedge.exe",
            "Google/Chrome/Application/chrome.exe",
        ):
            for folder in ("ProgramFiles(x86)", "ProgramFiles", "LocalAppData"):
                path = Path(os.environ.get(folder, "")) / program
                if path.is_file():
                    subprocess.Popen(
                        [str(path), "--app=" + url, "--window-size=1460,950"],
                        close_fds=True,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    return
    webbrowser.open(url)


def fetch(all_voices: bool):
    from .catalog import CONFIG, MODEL, NETWORK, STARTERS, VOICES, asset
    from .engine import Kokoro, style_bank

    for repo, file in ((CONFIG, "config.json"), (MODEL, NETWORK)):
        print(f"Checking {file}", flush=True)
        asset(repo, file)
    for voice in VOICES if all_voices else STARTERS:
        print(f"Checking {voice}", flush=True)
        style_bank(voice)
    Kokoro()
    print("Kokoro is ready.")


def main():
    parser = argparse.ArgumentParser(prog="studio.py")
    parser.add_argument(
        "command", choices=["serve", "launch", "stdio", "fetch", "check"], nargs="?", default="launch"
    )
    parser.add_argument("--port", type=int, default=int(os.environ.get("KOKORO_PORT", "7863")))
    parser.add_argument(
        "--idle-seconds", type=int, help="Stop after inactivity. Zero keeps the service running."
    )
    parser.add_argument("--all-voices", action="store_true", help="Fetch all 54 voice banks")
    args = parser.parse_args()
    idle = args.idle_seconds
    if idle is None:
        idle = 0 if args.command == "serve" else int(os.environ.get("KOKORO_IDLE_SECONDS", "600"))
    if idle < 0:
        parser.error("Idle seconds must be nonnegative")
    if not 1 <= args.port <= 65535:
        parser.error("Invalid port")
    if args.command == "check":
        from .catalog import STARTERS, inventory, model_ready
        from .mcp import UI_FILE
        from .phonetics import transcribe
        from .server import DIST

        try:
            transcribe("Hello", "en-us")
        except (RuntimeError, ValueError) as exc:
            raise SystemExit(str(exc)) from exc
        if not UI_FILE.is_file() or not (DIST / "index.html").is_file():
            raise SystemExit("Run npm run build in frontend to build both views.")
        available = {v["id"] for v in inventory() if v["cached"]}
        if not model_ready() or not available.issuperset(STARTERS):
            raise SystemExit("Run studio.py fetch to prepare the starter voices.")
        print(f"Desktop, MCP Apps, eSpeak NG and {len(available)} cached Kokoro presets are ready.")
    elif args.command == "fetch":
        try:
            fetch(args.all_voices)
        except (ValueError, RuntimeError, OSError) as exc:
            raise SystemExit(str(exc)) from exc
    elif args.command == "serve":
        from .server import create_server

        create_server(args.port, idle_seconds=idle).run()
    elif args.command == "stdio":
        import anyio

        from .relay import relay

        anyio.run(relay, ensure(args.port, idle) + "/mcp")
    else:
        if not (ROOT / "frontend/dist/index.html").is_file():
            raise SystemExit("Run Install.cmd before opening the studio.")
        try:
            url = ensure(args.port, idle)
        except (RuntimeError, OSError) as exc:
            raise SystemExit(str(exc)) from exc
        open_window(url)
