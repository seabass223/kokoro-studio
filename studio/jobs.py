"""One local FIFO, shared by Studio, Streamable HTTP and the stdio bridge."""

import logging
import sqlite3
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field

from .library import Library, timestamp
from .plan import Plan, compile_plan
from .schema import Resolved, SpeechRequest

PROFILE = "dev.micro-ui/jobs"
PROFILE_VERSION = "0.1.0"
TOOLS = {"statusTool": "job_status", "resultTool": "job_result", "cancelTool": "job_cancel"}
POLL_MS = 500
TTL_MS = 3_600_000
MAX_QUEUE = 24


class QueueFull(RuntimeError):
    pass


class Cancelled(Exception):
    pass


@dataclass
class Job:
    request: Resolved
    source: str
    plan: Plan | None
    expected: dict | None
    replayed_from: str | None
    id: str = field(default_factory=lambda: "take_" + uuid.uuid4().hex)
    created: str = field(default_factory=timestamp)
    start: float = field(default_factory=time.monotonic)
    updated: str = field(default_factory=timestamp)
    phase: str = "queued"
    message: str = "Waiting in the queue"
    progress: float = 0
    state: str = "working"
    cancelled: bool = False
    finished: float | None = None

    def handle(self):
        return {
            "jobId": self.id,
            "state": "working",
            "createdAt": self.created,
            "pollIntervalMs": POLL_MS,
            "ttlMs": TTL_MS,
            **TOOLS,
        }

    def change(self, phase: str, progress: float, message: str, state: str = "working"):
        self.phase, self.message, self.state = phase, message, state
        self.progress = max(progress, self.progress)
        self.updated = timestamp()
        if state != "working":
            self.finished = time.monotonic()

    def status(self):
        req = self.request
        result = {
            "jobId": self.id,
            "state": self.state,
            "phase": self.phase,
            "message": self.message,
            "progress": round(self.progress, 4),
            "elapsedMs": int(((self.finished or time.monotonic()) - self.start) * 1000),
            "updatedAt": self.updated,
            "pollIntervalMs": POLL_MS,
            "data": {
                "title": req.title,
                "voice_id": req.voice_id,
                "voice_name": req.voice_name,
                "source": self.source,
                "project": req.project,
            },
        }
        if self.state == "failed":
            result["error"] = {"code": "failed", "message": self.message}
        return result


class Jobs:
    def __init__(self, library: Library, engine=None):
        self.library = library
        self.engine = engine
        self.lock = threading.Condition()
        self.items: dict[str, Job] = {}
        self.pending: deque[Job] = deque()
        self.running: Job | None = None
        self.closed = False
        self.worker = threading.Thread(target=self._work, name="kokoro", daemon=True)
        self.worker.start()

    def _expire(self):
        cutoff = time.monotonic() - TTL_MS / 1000
        for uid in [k for k, j in self.items.items() if j.finished and j.finished < cutoff]:
            del self.items[uid]

    def preview(self, request: SpeechRequest) -> dict:
        params, plan, _ = self.library.resolve(request)
        plan = plan or compile_plan(params.text, params.mode, params.settings)
        return {
            "request": params.model_dump(),
            "plan": plan.model_dump(),
            "phoneme_script": plan.phoneme_script(),
            "ratios": params.settings.ratios,
        }

    def start(self, request: SpeechRequest, source: str) -> dict:
        params, plan, expected = self.library.resolve(request)
        job = Job(params, source, plan, expected, request.replay_take_id)
        with self.lock:
            self._expire()
            if self.closed or len(self.pending) >= MAX_QUEUE:
                raise QueueFull("The render queue is full. Try again shortly.")
            self.items[job.id] = job
            self.pending.append(job)
            self.lock.notify_all()
            return job.handle()

    def _record_status(self, job: Job):
        try:
            self.library.record_status(job.status(), TTL_MS)
        except sqlite3.Error:
            # Keep the worker and the in-memory handle usable if the disk is full.
            logging.exception("Could not persist status for job %s", job.id)

    def _lookup(self, job_id: str) -> Job | None:
        job = self.items.get(job_id)
        if job and job.finished and time.monotonic() - job.finished >= TTL_MS / 1000:
            del self.items[job_id]
            job = None
        return job

    def status(self, job_id: str) -> dict:
        with self.lock:
            job = self._lookup(job_id)
            return job.status() if job else self.library.finished_status(job_id)

    def snapshot(self):
        with self.lock:
            self._expire()
            active = [self.running] if self.running else []
            return [j.status() for j in [*active, *self.pending]]

    def cancel(self, job_id: str) -> dict:
        with self.lock:
            job = self._lookup(job_id)
            if job is None:
                return self.library.finished_status(job_id)
            if job.state == "working":
                job.cancelled = True
                if job is self.running:
                    job.change("cancelling", job.progress, "Stopping after this step")
                else:
                    self.pending.remove(job)
                    job.change("cancelled", job.progress, "Cancelled before synthesis", "cancelled")
                    self._record_status(job)
                self.lock.notify_all()
            return job.status()

    def close(self):
        with self.lock:
            self.closed = True
            for job in list(self.pending):
                self.cancel(job.id)
            if self.running:
                self.cancel(self.running.id)
            self.lock.notify_all()
        self.worker.join(timeout=10)

    def _work(self):
        while True:
            with self.lock:
                self.lock.wait_for(lambda: self.closed or self.pending)
                if self.closed:
                    return
                self.running = job = self.pending.popleft()
            try:
                self._render(job)
            except Cancelled:
                with self.lock:
                    job.change("cancelled", job.progress, "Render cancelled", "cancelled")
            except Exception as exc:
                if not isinstance(exc, ValueError):
                    logging.exception("Render %s failed", job.id)
                with self.lock:
                    if job.cancelled:
                        job.change("cancelled", job.progress, "Render cancelled", "cancelled")
                    else:
                        job.change("failed", job.progress, str(exc) or type(exc).__name__, "failed")
            finally:
                with self.lock:
                    self._record_status(job)
                    self.running = None
                    self.lock.notify_all()

    def _render(self, job: Job):
        def notify(phase: str, progress: float, message: str):
            with self.lock:
                if job.cancelled:
                    raise Cancelled
                job.change(phase, progress, message)
                self.lock.notify_all()

        notify("planning", 0.015, "Preparing phonemes and timing")
        req = job.request
        plan = job.plan or compile_plan(req.text, req.mode, req.settings)
        if self.engine is None:
            from .engine import Engine

            self.engine = Engine()
        audio, render = self.engine.render(plan, req.settings, notify)
        if job.expected:
            actual = render["file_hashes"].copy()
            # A verified replay of a pre-alignment take can add the new sidecar.
            if "alignment.json" not in job.expected:
                actual.pop("alignment.json", None)
            if job.expected != actual:
                raise ValueError(
                    "Replay differs from the original take. Check model and runtime versions in the recipe."
                )
        notify("saving", 0.98, "Saving audio, alignment and recipe")
        with self.lock:
            if job.cancelled:
                raise Cancelled
            self.library.publish(job.id, req, plan, audio, render, job.source, job.replayed_from)
            job.change(
                "done", 1, "Verified identical replay" if job.expected else "Take ready", "completed"
            )
