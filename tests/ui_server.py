"""Isolated real renderer for the browser suite. Shut down when the parent removes its flag."""

import runpy
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path


def main():
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    runpy.run_path(str(root / "studio.py"))["bootstrap"]()

    from studio.catalog import MODEL, cached, model_ready, voice_file
    from studio.server import create_server

    if not model_ready() or not all(
        cached(MODEL, voice_file(v)) for v in ["af_heart", "af_sarah", "af_bella"]
    ):
        raise SystemExit("Browser tests need the starter voices. Run studio.py fetch first.")
    with tempfile.TemporaryDirectory(prefix="kokoro-ui-") as tmp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        server = create_server(port, Path(tmp), log_level="warning")

        def watch():
            # A blocking read on a Windows CRT pipe can stall native DLL initialization.
            flag = Path(sys.argv[1])
            expires = time.monotonic() + 240
            while flag.is_file() and time.monotonic() < expires:
                time.sleep(0.15)
            server.should_exit = True

        threading.Thread(target=watch, daemon=True).start()
        print(f"http://127.0.0.1:{port}", flush=True)
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
