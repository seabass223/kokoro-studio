"""Versioned voices, terminal jobs and an index of immutable audio, alignment and recipes."""

import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from . import ROOT
from .catalog import VOICES
from .plan import Plan, compile_plan
from .schema import Resolved, SaveVoice, Settings, SpeechRequest, Voice

TAKE_ID = re.compile(r"take_[a-f0-9]{32}")
VOICE_REF = re.compile(r"([a-z0-9][a-z0-9_-]{0,63})(?:@([1-9]\d{0,8}))?")
FILES = {
    "audio.wav": ("audio/wav", "primary"),
    "dry.wav": ("audio/wav", "auxiliary"),
    "recipe.json": ("application/json", "auxiliary"),
    "alignment.json": ("application/json", "auxiliary"),
}
PREFIX = {"audio.wav": "", "dry.wav": "dry_", "recipe.json": "recipe_", "alignment.json": "alignment_"}


def automatic_title(text: str) -> str:
    line = re.sub(r"\[(.*?)\]\(/[^/]+/\)", r"\1", text.strip().splitlines()[0])
    line = re.sub(r"\[\d+ms(?:@\d+ms)?\]", "", line, flags=re.IGNORECASE)
    first = re.split(r"(?<=[.!?])\s", line, maxsplit=1)[0]
    return first if len(first) <= 64 else (first[:63].rsplit(" ", 1)[0] + "…")


class Conflict(ValueError):
    """Another client has saved this ID since it was opened."""


def timestamp() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def library_path() -> Path:
    return Path(os.getenv("KOKORO_LIBRARY") or ROOT / "outputs").expanduser().resolve()


class Library:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self.takes = self.root / "takes"
        self.takes.mkdir(parents=True, exist_ok=True)
        self.db = self.root / "studio.sqlite3"
        with closing(self.connect()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS voices (
                    id TEXT NOT NULL, version INTEGER NOT NULL, created TEXT NOT NULL, data TEXT NOT NULL,
                    PRIMARY KEY (id, version)
                );
                CREATE TABLE IF NOT EXISTS takes (
                    id TEXT PRIMARY KEY, created TEXT NOT NULL, data TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS recent ON takes(created DESC);
                CREATE TABLE IF NOT EXISTS finished_jobs (
                    id TEXT PRIMARY KEY, expires REAL NOT NULL, data TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS expiry ON finished_jobs(expires);
            """)
            db.execute("DELETE FROM finished_jobs WHERE expires<=?", (time.time(),))
            sample = Voice.model_validate_json((ROOT / "examples/reader.json").read_bytes())
            db.execute(
                "INSERT OR IGNORE INTO voices VALUES (?, 1, ?, ?)",
                (sample.voice_id, timestamp(), sample.model_dump_json()),
            )

    def connect(self):
        db = sqlite3.connect(self.db, timeout=10)
        db.row_factory = sqlite3.Row
        return db

    @staticmethod
    def _saved(row: sqlite3.Row) -> dict:
        return {
            **Voice.model_validate_json(row["data"]).model_dump(),
            "version": row["version"],
            "created_at": row["created"],
            "builtin": False,
        }

    def voices(self) -> list[dict]:
        with closing(self.connect()) as db:
            rows = db.execute("""
                SELECT * FROM voices v WHERE version =
                  (SELECT MAX(version) FROM voices WHERE id = v.id)
                ORDER BY created DESC, id
            """)
            return [self._saved(row) for row in rows]

    def voice(self, ref: str) -> dict:
        match = VOICE_REF.fullmatch(ref.strip().lower())
        if not match:
            raise ValueError("Use a voice ID like reader or a version like reader@1.")
        voice_id, revision = match.groups()
        if voice_id in VOICES and not revision:
            lang = VOICES[voice_id]
            voice = Voice(
                voice_id=voice_id,
                name=voice_id[3:].capitalize(),
                mode="phonemes" if lang in ("ja", "zh") else "text",
                settings=Settings(blend={voice_id: 1}, language=lang),
            )
            return {**voice.model_dump(), "builtin": True, "version": None, "created_at": None}
        with closing(self.connect()) as db:
            row = db.execute(
                """
                SELECT * FROM voices WHERE id=? AND (? IS NULL OR version=?)
                ORDER BY version DESC LIMIT 1
            """,
                (voice_id, revision, revision),
            ).fetchone()
        if not row:
            raise FileNotFoundError(f"No voice named {ref!r}. Use list_voices to find an ID.")
        return self._saved(row)

    def save(self, request: SaveVoice) -> dict:
        if request.from_take_id:
            frozen = Resolved.model_validate(self.recipe(request.from_take_id)["request"])
            settings, mode, sample = frozen.settings, frozen.mode, frozen.text
        else:
            settings, mode, sample = request.settings, request.mode or "text", request.sample_text
        voice = Voice(
            voice_id=request.voice_id,
            name=request.name or request.voice_id,
            settings=settings,
            mode=mode,
            sample_text=sample,
        )
        if voice.sample_text:
            compile_plan(voice.sample_text, voice.mode, voice.settings)
        data = voice.model_dump()
        with closing(self.connect()) as db, db:
            # Check and append under one write lock, across processes as well as threads.
            db.execute("BEGIN IMMEDIATE")
            latest = db.execute(
                "SELECT MAX(version) FROM voices WHERE id=?", (request.voice_id,)
            ).fetchone()[0]
            if latest != request.expected_version:
                if latest is None:
                    raise Conflict("This voice ID is new. Omit expected_version to create it.")
                raise Conflict(
                    f"{request.voice_id} is at version {latest}. Reload it or save under a new ID."
                )
            version = (latest or 0) + 1
            db.execute(
                "INSERT INTO voices VALUES (?, ?, ?, ?)",
                (request.voice_id, version, timestamp(), json.dumps(data, ensure_ascii=False)),
            )
        return self.voice(f"{request.voice_id}@{version}")

    def resolve(self, request: SpeechRequest) -> tuple[Resolved, Plan | None, dict | None]:
        if request.replay_take_id:
            recipe = self.recipe(request.replay_take_id)
            frozen = Resolved.model_validate(recipe["request"])
            plan = Plan.model_validate(recipe["plan"])
            plan.restore_words(frozen.mode)
            return (
                frozen.model_copy(
                    update={
                        "title": request.title or frozen.title,
                        "project": request.project or frozen.project,
                    }
                ),
                plan,
                recipe["render"]["file_hashes"],
            )
        voice = self.voice(request.voice_id or "af_heart")
        params = voice["settings"]
        if request.settings:
            params = {**params, **request.settings.overrides()}
        settings = Settings.model_validate(params)
        custom = not request.voice_id and settings.blend != voice["settings"]["blend"]
        result = Resolved(
            text=request.text,
            mode=request.mode or voice["mode"],
            voice_id="blend" if custom else voice["voice_id"],
            voice_name="Custom blend" if custom else voice["name"],
            version=voice["version"],
            settings=settings,
            title=request.title or automatic_title(request.text),
            project=request.project,
        )
        return result, None, None

    def record_status(self, status: dict, ttl_ms: int):
        """An idle shutdown must not invalidate the TTL advertised to MCP clients."""
        now = time.time()
        with closing(self.connect()) as db, db:
            db.execute("DELETE FROM finished_jobs WHERE expires<=?", (now,))
            db.execute(
                "INSERT OR REPLACE INTO finished_jobs VALUES (?,?,?)",
                (status["jobId"], now + ttl_ms / 1000, json.dumps(status, ensure_ascii=False)),
            )

    def finished_status(self, job_id: str) -> dict:
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT data FROM finished_jobs WHERE id=? AND expires>?", (job_id, time.time())
            ).fetchone()
        if row:
            return json.loads(row[0])
        raise FileNotFoundError(
            f"Job {job_id!r} is unknown or expired. Saved takes remain in list_takes."
        )

    def file(self, take_id: str, name: str) -> Path:
        if not TAKE_ID.fullmatch(take_id) or name not in FILES:
            raise FileNotFoundError("Unknown take or file.")
        return self.takes / take_id / name

    def publish(
        self,
        take_id: str,
        request: Resolved,
        plan: Plan,
        audio: dict[str, bytes],
        render: dict,
        source: str,
        replayed_from: str | None,
    ) -> dict:
        created = timestamp()
        wav_file = self.file(take_id, "audio.wav")
        recipe_file = self.file(take_id, "recipe.json")
        manifest = {
            "format": "kokoro-studio/1",
            "take_id": take_id,
            "created_at": created,
            "source": source,
            "replayed_from": replayed_from,
            "request": request.model_dump(),
            "plan": plan.model_dump(),
            "render": render,
        }
        recipe = (json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
        summary = {
            "id": take_id,
            "created_at": created,
            "title": request.title,
            "text": request.text,
            "project": request.project,
            "voice_id": request.voice_id,
            "voice_name": request.voice_name,
            "version": request.version,
            "source": source,
            "seconds": render["audio"]["seconds"],
            "sha256": render["wav_sha256"],
            "path": str(wav_file),
            "recipe_path": str(recipe_file),
            "recipe_sha256": hashlib.sha256(recipe).hexdigest(),
            "size": len(audio["audio.wav"]),
            "channels": render["audio"]["channels"],
            "sample_rate": render["audio"]["sample_rate"],
            "recipe_size": len(recipe),
            "warnings": plan.warnings,
        }
        if "dry.wav" in audio:
            summary.update(
                dry_sha256=render["file_hashes"]["dry.wav"],
                dry_size=len(audio["dry.wav"]),
                dry_path=str(self.file(take_id, "dry.wav")),
                dry_seconds=render["audio"]["dry_seconds"],
            )
        if "alignment.json" in audio:
            summary.update(
                alignment_path=str(self.file(take_id, "alignment.json")),
                alignment_sha256=render["file_hashes"]["alignment.json"],
                alignment_size=len(audio["alignment.json"]),
            )
        # Only committed index rows are visible to other clients.
        wav_file.parent.mkdir()
        try:
            for filename, data in {**audio, "recipe.json": recipe}.items():
                self.file(take_id, filename).write_bytes(data)
            with closing(self.connect()) as db, db:
                db.execute(
                    "INSERT INTO takes VALUES (?, ?, ?)",
                    (take_id, created, json.dumps(summary, ensure_ascii=False)),
                )
        except BaseException:
            for filename in FILES:
                self.file(take_id, filename).unlink(missing_ok=True)
            wav_file.parent.rmdir()
            raise
        return summary

    def take(self, take_id: str) -> dict:
        if TAKE_ID.fullmatch(take_id):
            with closing(self.connect()) as db:
                row = db.execute("SELECT data FROM takes WHERE id=?", (take_id,)).fetchone()
                if row:
                    return json.loads(row[0])
        raise FileNotFoundError(f"No take {take_id!r}.")

    def recent(self, limit: int = 30, offset: int = 0, query: str = "") -> list[dict]:
        with closing(self.connect()) as db:
            rows = db.execute(
                """
               SELECT data FROM takes WHERE instr(lower(
                  json_extract(data,'$.title') || ' ' || json_extract(data,'$.text') || ' ' ||
                  json_extract(data,'$.project') || ' ' || json_extract(data,'$.voice_id') || ' ' ||
                  json_extract(data,'$.voice_name')), lower(?)) > 0
               ORDER BY created DESC, rowid DESC LIMIT ? OFFSET ?
            """,
                (query.strip(), limit, offset),
            )
            return [json.loads(row[0]) for row in rows]

    def read(self, take_id: str, name: str) -> bytes:
        take = self.take(take_id)
        path = self.file(take_id, name)
        expected = take.get(PREFIX[name] + "sha256")
        if expected is None:
            raise FileNotFoundError(f"No {name} for this take.")
        content = path.read_bytes()
        if hashlib.sha256(content).hexdigest() != expected:
            raise ValueError(f"{name} has changed since the take was saved.")
        return content

    def recipe(self, take_id: str) -> dict:
        return json.loads(self.read(take_id, "recipe.json"))
