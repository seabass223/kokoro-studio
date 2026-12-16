"""Kokoro Studio launcher. Run from any working directory, including an MCP host."""

import json
import os
import site
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def bootstrap():
    """Prefer this project's devstore environment. Optional local sites support read-only workspaces."""
    exe = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if exe.is_file():
        if not exe.samefile(sys.executable):
            args = [str(exe), "-X", "utf8", str(Path(__file__).resolve()), *sys.argv[1:]]
            if os.name == "nt":
                raise SystemExit(subprocess.call(args))
            os.execv(exe, args)
    elif (config := ROOT / "runtime.local.json").is_file():
        # Machine-specific, ignored by source control. Never modify the borrowed environments.
        for directory in json.loads(config.read_text("utf-8"))["sites"]:
            site.addsitedir(str((ROOT / directory).resolve()))


if __name__ == "__main__":
    bootstrap()
    if sys.argv[1:2] == ["test"]:
        import pytest

        raise SystemExit(pytest.main(sys.argv[2:]))
    from studio.cli import main

    main()
