"""Serve the desktop UI, JSON API and MCP Apps on the same loopback origin."""

import ipaddress
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

import anyio
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import ROOT, VERSION
from .catalog import LANGUAGES, inventory, model_ready
from .jobs import Jobs
from .library import FILES, Conflict, Library, library_path
from .mcp import UI_FILE, build, readable
from .schema import AuditionRequest, SaveVoice, SpeechRequest

DIST = ROOT / "frontend" / "dist"


def create_server(port: int, root: Path | None = None, *, log_level="info", idle_seconds=0):
    import uvicorn

    # The service uses TCP only. Selector avoids stale connections on Windows
    # when a browser abandons a WAV byte-range request while seeking.
    app = create_app(port, root)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        loop="asyncio:SelectorEventLoop",
        access_log=False,
        proxy_headers=False,
        log_level=log_level,
        timeout_graceful_shutdown=5,
    )
    server = uvicorn.Server(config)
    if idle_seconds:
        app.state.idle_seconds = idle_seconds
        app.state.on_idle = lambda: setattr(server, "should_exit", True)
    return server


def loopback(value: str, *, host=False) -> bool:
    try:
        url = urlsplit("//" + value if host else value)
        if not host and url.scheme not in ("http", "https"):
            return False
        if url.username or url.password or url.path or url.query or url.fragment:
            return False
        return url.hostname == "localhost" or ipaddress.ip_address(url.hostname or "").is_loopback
    except ValueError:
        return False


@dataclass
class Activity:
    last: float = field(default_factory=time.monotonic)
    requests: int = 0

    def expired(self, timeout: float, jobs: Jobs):
        if self.requests or jobs.snapshot():
            self.last = time.monotonic()
        return time.monotonic() - self.last >= timeout


class LocalOnly:
    def __init__(self, app, activity: Activity):
        self.app = app
        self.activity = activity

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = {k: v.decode("latin-1") for k, v in scope["headers"]}
            host, origin = headers.get(b"host", ""), headers.get(b"origin")
            if (
                not loopback(host, host=True)
                or (origin is not None and not loopback(origin))
                or (origin is None and headers.get(b"sec-fetch-site") == "cross-site")
            ):
                await JSONResponse({"detail": "Local access only."}, status_code=403)(
                    scope, receive, send
                )
                return
            if scope["path"].startswith("/api/") and scope["method"] == "POST":
                if not headers.get(b"content-type", "").lower().startswith("application/json"):
                    await JSONResponse({"detail": "Send JSON."}, status_code=415)(scope, receive, send)
                    return
            self.activity.requests += 1
            try:
                await self.app(scope, receive, send)
            finally:
                self.activity.requests -= 1
                self.activity.last = time.monotonic()
            return
        await self.app(scope, receive, send)


def create_app(port=7863, root: Path | None = None, *, engine=None) -> FastAPI:
    library = Library(root or library_path())
    jobs = Jobs(library, engine)
    url = f"http://127.0.0.1:{port}"
    mcp = build(jobs, url)
    http = mcp.streamable_http_app()
    activity = Activity()

    async def watch_idle():
        timeout = app.state.idle_seconds
        while True:
            await anyio.sleep(min(timeout / 2, 5))
            if activity.expired(timeout, jobs):
                app.state.on_idle()
                return

    @asynccontextmanager
    async def lifespan(_):
        try:
            async with mcp.session_manager.run(), anyio.create_task_group() as group:
                if app.state.idle_seconds:
                    group.start_soon(watch_idle)
                try:
                    yield
                finally:
                    group.cancel_scope.cancel()
        finally:
            jobs.close()

    app = FastAPI(
        title="Kokoro Studio", version=VERSION, lifespan=lifespan, docs_url=None, redoc_url=None
    )
    app.add_middleware(LocalOnly, activity=activity)
    app.state.idle_seconds = 0
    app.state.jobs = jobs
    app.router.routes.extend(http.routes)

    @app.exception_handler(ValueError)
    @app.exception_handler(FileNotFoundError)
    @app.exception_handler(RuntimeError)
    async def failure(_: Request, exc: Exception):
        code = (
            404
            if isinstance(exc, FileNotFoundError)
            else 409
            if isinstance(exc, Conflict)
            else 503
            if isinstance(exc, RuntimeError)
            else 400
        )
        return JSONResponse({"detail": readable(exc)}, status_code=code)

    @app.exception_handler(RequestValidationError)
    async def bad_args(_: Request, exc: RequestValidationError):
        lines = [
            f"{'.'.join(map(str, err['loc'][1:])) or 'Request'}: {err['msg']}"
            for err in exc.errors()[:4]
        ]
        return JSONResponse({"detail": " ".join(lines)}, status_code=422)

    @app.get("/api/health")
    def health():
        return {
            "app": "kokoro-studio",
            "alignment": True,
            "audition": True,
            "pitch": True,
            "idle_seconds": app.state.idle_seconds,
            "version": VERSION,
            "ui": (DIST / "index.html").is_file(),
            "mcp_ui": UI_FILE.is_file(),
        }

    @app.get("/api/studio")
    def studio():
        return {
            "voices": library.voices(),
            "base_voices": inventory(),
            "languages": LANGUAGES,
            "cached": model_ready(),
            "version": VERSION,
            "library": str(library.root),
            "mcp_url": url + "/mcp",
            "mcp_ui": UI_FILE.is_file(),
            "stdio": {
                "command": sys.executable,
                "args": ["-X", "utf8", str(ROOT / "studio.py"), "stdio", "--port", str(port)],
            },
        }

    @app.get("/api/state")
    def state():
        recent = library.recent(1)
        return {
            "jobs": jobs.snapshot(),
            "latest": recent[0]["id"] if recent else None,
            "loaded": getattr(jobs.engine, "model", None) is not None,
        }

    @app.get("/api/voices/{voice_id}")
    def voice(voice_id: str):
        return library.voice(voice_id)

    @app.post("/api/voices")
    def save(request: SaveVoice):
        return library.save(request)

    @app.post("/api/preview")
    def preview(request: SpeechRequest):
        return jobs.preview(request)

    @app.post("/api/audition")
    async def audition(body: AuditionRequest, request: Request):
        return await listen(body, request, trace=False)

    @app.post("/api/pitch")
    async def pitch(body: AuditionRequest, request: Request):
        return await listen(body, request, trace=True)

    async def listen(body: AuditionRequest, request: Request, *, trace: bool):
        clip = jobs.audition(body, trace=trace)
        try:
            while not clip.done():
                if await request.is_disconnected():
                    return Response(status_code=204)
                await anyio.sleep(0.05)
            if clip.cancelled():
                raise RuntimeError("Studio is shutting down.")
            if trace:
                return JSONResponse(clip.result(), headers={"Cache-Control": "no-store"})
            return Response(
                clip.result(),
                media_type="audio/wav",
                headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
            )
        finally:
            # Stopped playback should not occupy the CPU if it hasn't started yet.
            clip.cancel()

    @app.post("/api/jobs", status_code=202)
    def start(request: SpeechRequest):
        return jobs.start(request, "studio")

    @app.get("/api/jobs/{job_id}")
    def status(job_id: str):
        return jobs.status(job_id)

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel(job_id: str):
        return jobs.cancel(job_id)

    @app.get("/api/takes")
    def takes(
        limit: int = Query(30, ge=1, le=100),
        offset: int = Query(0, ge=0),
        query: str = Query("", max_length=300),
    ):
        return library.recent(limit, offset, query)

    @app.get("/api/takes/{take_id}")
    def take(take_id: str):
        return library.take(take_id)

    @app.get("/api/takes/{take_id}/{name}")
    def resource(take_id: str, name: str):
        if name in ("recipe.json", "alignment.json"):
            return Response(library.read(take_id, name), media_type="application/json")
        library.take(take_id)
        path = library.file(take_id, name)
        if not path.is_file():
            raise HTTPException(404, "Missing file in library.")
        return FileResponse(
            path, media_type=FILES[name][0], headers={"X-Content-Type-Options": "nosniff"}
        )

    @app.get("/")
    def home():
        if not (DIST / "index.html").is_file():
            raise HTTPException(503, "Run npm run build in frontend.")
        return FileResponse(
            DIST / "index.html",
            headers={
                "Cache-Control": "no-cache",
                "X-Frame-Options": "DENY",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data:; font-src 'self' data:; object-src 'none'; "
                "base-uri 'none'; frame-ancestors 'none'",
            },
        )

    if DIST.is_dir():
        app.mount("/", StaticFiles(directory=DIST), name="studio")
    return app
