"""MCP Apps plus the dev.micro-ui/jobs 0.1.0 profile used by YuE2 Studio."""

import base64
import json
import time
from typing import Annotated

import anyio
from mcp.server.apps import Apps, client_supports_apps
from mcp.server.extension import Extension, ToolBinding
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.context import Context
from mcp.server.mcpserver.resources.base import Resource
from mcp_types import AudioContent, CallToolResult, ResourceLink, TextContent
from pydantic import Field, ValidationError

from . import ROOT, VERSION
from .catalog import LANGUAGES, inventory
from .jobs import POLL_MS, PROFILE, PROFILE_VERSION, TOOLS, TTL_MS, Jobs, QueueFull
from .library import FILES, PREFIX
from .pitch import PRESETS
from .schema import AuditionRequest, Mode, SaveVoice, Settings, SpeechRequest

UI_URI = "ui://kokoro/speech.html"
UI_FILE = ROOT / "frontend" / "dist-micro" / "micro.html"
VISIBLE = {"visibility": ["model", "app"]}
JOB_ARGS = {
    "job_status": {"jobId", "waitMs"},
    "job_cancel": {"jobId"},
    "job_result": {"jobId", "inline"},
}
ARGUMENTS = {
    **JOB_ARGS,
    "generate_speech": set(SpeechRequest.model_fields),
    "preview_speech": {"voice_id", "text", "settings", "mode"},
    "audition_phonemes": set(AuditionRequest.model_fields),
    "pitch_guide": {"voice_id", "text", "settings", "mode", "pass_index"},
    "audition_speech": {"voice_id", "text", "settings", "mode", "pass_index"},
    "save_voice": set(SaveVoice.model_fields),
    "list_voices": set(),
    "get_voice": {"voice_id"},
    "list_takes": {"query", "limit", "offset"},
    "get_take": {"take_id"},
}

PassIndex = Annotated[int, Field(ge=1, le=256, description="1-based chunk number from preview_speech.")]
PITCH_HELP = (
    "Shape delivery with settings.pitch. Choose the intended feeling from context. "
    "Use a single meaningful word first, then listen before adding more. "
    "A gentle question can show curiosity, while a fall can signal certainty. "
    "A small emphasis can sound warm or insistent depending on the line. "
    "For skepticism try uncertain. For empathy try soften with a slightly slower sentence. "
    "For delight try excited on one key word. Avoid applying a preset to every word. "
    "Pitch alone cannot guarantee an emotion. "
    "Use preview_speech for word labels and sounds. Match text ignoring case or raw phonemes exactly. "
    "occurrence counts from 1 across the script. Use one cue per occurrence. "
    "For a vowel, set phone_start to the 1-based sound number. Optional phone_end is inclusive. "
    "Stress and length marks stay with their sound. Unvoiced sounds have no pitch to bend. "
    "Choose preset OR 2–9 evenly spaced points from -6 to +6 semitones relative to the starting pitch. "
    "strength blends the natural contour (0) with the target (1). Try 0.4–0.7 for subtle delivery. "
    "Examples include an intent label for reference. Omit that label when calling tools. "
    "Listen with audition_speech, then send the same settings to generate_speech. "
    "A pitch list replaces inherited cues. Pass [] for the original intonation."
)
PITCH_EXAMPLES = [
    {
        "intent": "curious",
        "text": "Can you find the moon?",
        "settings": {"pitch": [{"word": "moon", "preset": "question"}]},
    },
    {
        "intent": "reassuring",
        "text": "You are safe.",
        "settings": {"pitch": [{"word": "safe", "preset": "soften", "strength": 0.5}], "speed": 0.95},
    },
    {
        "intent": "surprised",
        "text": "Really? Really?",
        "settings": {
            "pitch": [{"word": "Really", "occurrence": 2, "preset": "excited", "strength": 0.8}]
        },
    },
    {
        "intent": "tentative",
        "mode": "phonemes",
        "text": "kæn ju fˈInd ðə mˈun?",
        "settings": {"pitch": [{"word": "mˈun", "points": [0, -1, -2, 1, 4]}]},
    },
]


def answer(text: str, data: dict) -> CallToolResult:
    return CallToolResult(content=[TextContent(text=text)], structured_content=data)


def error(code: str, message: str, **details) -> CallToolResult:
    return CallToolResult(
        content=[TextContent(text=f"{code}: {message}")],
        is_error=True,
        structured_content={"error": {"code": code, "message": message, **details}},
    )


def readable(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        return " ".join(
            f"{'.'.join(map(str, e['loc'])) or 'Input'}: {e['msg']}" for e in exc.errors()[:4]
        )
    return str(exc)


class JobProfile(Extension):
    identifier = PROFILE

    def __init__(self, tools):
        self.companions = tools

    def settings(self):
        return {"version": PROFILE_VERSION}

    def tools(self):
        return self.companions

    async def intercept_tool_call(self, params, ctx, call_next):
        # The SDK's outer argument object can otherwise ignore misspelled settings.
        allowed = ARGUMENTS.get(params.name)
        if allowed is not None and (extra := set(params.arguments or {}) - allowed):
            return error(
                "invalid_input",
                f"Unknown arguments: {', '.join(sorted(extra))}. "
                "Put blend, speed, pronunciations and effects inside settings.",
            )
        result = await call_next(ctx)
        if isinstance(result, CallToolResult) and result.is_error and not result.structured_content:
            return error(
                "invalid_input",
                next(
                    (v.text for v in result.content if isinstance(v, TextContent)),
                    "Check the tool arguments.",
                ),
            )
        return result


class StudioView(Resource):
    async def read(self) -> str:
        if not UI_FILE.is_file():
            raise ValueError("Build the Studio UI with npm run build in frontend.")
        return UI_FILE.read_text("utf-8")


def artifacts(take: dict, base_url: str) -> list[dict]:
    result = []
    for name, (mime, role) in FILES.items():
        prefix = PREFIX[name]
        if prefix + "sha256" not in take:
            continue
        result.append(
            {
                "uri": f"kokoro://takes/{take['id']}/{name}",
                "url": f"{base_url}/api/takes/{take['id']}/{name}",
                "name": f"{take['id']}.wav" if role == "primary" else f"{take['id']}.{name}",
                "role": role,
                "mimeType": mime,
                "sha256": take[prefix + "sha256"],
                "size": take[prefix + "size"],
                **(
                    {"durationMs": round(take[prefix + "seconds"] * 1000)}
                    if mime == "audio/wav"
                    else {}
                ),
            }
        )
    return result


def build(jobs: Jobs, base_url: str):
    library = jobs.library
    apps = Apps()
    apps.add_resource(
        StudioView(
            uri=UI_URI,
            name="speech",
            title="Kokoro Studio",
            description="Voice selection, script, live progress and a paused player.",
        )
    )

    @apps.tool(
        resource_uri=UI_URI,
        visibility=VISIBLE["visibility"],
        name="generate_speech",
        title="Generate speech",
        meta={PROFILE: {"role": "start", **TOOLS}},
        description=(
            "Render local Kokoro-82M speech. Supply text and an optional saved voice_id (reader, "
            "reader@1) or base voice (default af_heart). settings overrides individual voice fields. "
            'Example settings: {"blend":{"af_heart":60,"af_sarah":25,"af_bella":15},'
            '"sentence_speeds":[0.95,1.05],"varispeed":0.98}. '
            "Use [word](/wˈɜɹd/) or [180ms] in text. Raw mode uses one phoneme line per pass. "
            'For emotion or sentiment, try settings.pitch=[{"word":"moon","preset":"question"}]. '
            "Call pitch_guide for expressive choices and audition_speech to compare before saving. "
            "To repeat a take exactly, give replay_take_id alone. With MCP Apps, omit text to open a "
            "form. Otherwise poll job_status, then call job_result. Read alignment.json for words "
            "and phonemes timed in seconds from the start of audio.wav. The recipe includes both "
            "hashes. Room mixes include a mono dry.wav stem."
        ),
    )
    async def generate_speech(
        ctx: Context,
        text: str | None = None,
        voice_id: str | None = None,
        settings: Settings | None = None,
        mode: Mode | None = None,
        title: str = "",
        project: Annotated[
            str, Field(description="Optional project name for the Studio library.")
        ] = "",
        replay_take_id: str | None = None,
    ) -> CallToolResult:
        if not (text or "").strip() and not replay_take_id and client_supports_apps(ctx):
            draft = {
                k: v
                for k, v in {
                    "voice_id": voice_id,
                    "mode": mode,
                    "title": title,
                    "project": project,
                }.items()
                if v
            }
            if settings:
                draft["settings"] = settings.overrides()
            return answer(
                "The speech form is open. Edit the voice and enter a line to start.",
                {
                    "state": "input_required",
                    "missing": ["text"],
                    "draft": draft,
                    "pollIntervalMs": POLL_MS,
                    "ttlMs": TTL_MS,
                    **TOOLS,
                },
            )
        try:
            request = SpeechRequest(
                text=text,
                voice_id=voice_id,
                settings=settings,
                mode=mode,
                title=title,
                project=project,
                replay_take_id=replay_take_id,
            )
            handle = jobs.start(request, "mcp")
        except QueueFull as exc:
            return error("busy", str(exc), retryAfterMs=1000)
        except (ValueError, FileNotFoundError) as exc:
            return error("invalid_input", readable(exc))
        except OSError as exc:
            return error("unavailable", str(exc))
        return answer(
            f"Speech queued. Call job_status with jobId {handle['jobId']} and waitMs 25000, "
            "then job_result when completed.",
            handle,
        )

    async def job_status(
        ctx: Context, jobId: str, waitMs: Annotated[int, Field(ge=0, le=30000)] = 0
    ) -> CallToolResult:
        """Get speech job progress. Optionally wait up to 30 seconds for a phase change or completion."""
        try:
            status = jobs.status(jobId)
        except FileNotFoundError as exc:
            return error("not_found", str(exc))
        phase = status["phase"]
        deadline = time.monotonic() + waitMs / 1000
        reported = None
        while status["state"] == "working" and status["phase"] == phase and time.monotonic() < deadline:
            if status["progress"] != reported:
                reported = status["progress"]
                await ctx.report_progress(reported, 1, status["message"])
            await anyio.sleep(min(0.1, max(0, deadline - time.monotonic())))
            status = jobs.status(jobId)
        return answer(f"{status['state']} ({status['progress']:.0%}) · {status['message']}", status)

    async def job_cancel(jobId: str) -> CallToolResult:
        """Cancel queued or running speech. Returns current state if already terminal."""
        try:
            status = jobs.cancel(jobId)
            return answer(status["message"], status)
        except FileNotFoundError as exc:
            return error("not_found", str(exc))

    async def job_result(jobId: str, inline: bool = False) -> CallToolResult:
        """Get paths, hashes and resource links for audio, alignment.json and recipe.json. Optional inline WAV ≤10 MB."""
        try:
            status = jobs.status(jobId)
        except FileNotFoundError as exc:
            return error("not_found", str(exc))
        if status["state"] == "working":
            return error("not_ready", "Speech is still rendering.", retryAfterMs=POLL_MS)
        if status["state"] != "completed":
            return error(status["state"], status["message"])
        return await result_for(jobId, inline)

    async def result_for(take_id: str, inline: bool = False):
        try:
            take = library.take(take_id)
            files = artifacts(take, base_url)
            content = [
                TextContent(
                    text=f"{take['voice_name']} · {take['seconds']:.2f}s · {take['path']}\n"
                    f"Replay with replay_take_id={take_id}. Recipe: {take['recipe_path']}"
                )
            ]
            content.extend(
                ResourceLink(uri=f["uri"], name=f["name"], mime_type=f["mimeType"], size=f["size"])
                for f in files
            )
            if inline and take["size"] <= 10_000_000:
                audio = await anyio.to_thread.run_sync(library.read, take_id, "audio.wav")
                content.append(
                    AudioContent(data=base64.b64encode(audio).decode(), mime_type="audio/wav")
                )
            return CallToolResult(
                content=content,
                structured_content={
                    "jobId": take_id,
                    "state": "completed",
                    "artifacts": files,
                    "data": {"take": take, "studioUrl": base_url},
                },
            )
        except (FileNotFoundError, ValueError) as exc:
            return error("not_found", str(exc))

    companions = [
        ToolBinding(
            fn,
            meta={PROFILE: {"role": role}, "ui": VISIBLE},
            kwargs={"name": fn.__name__, "title": title, "description": fn.__doc__},
        )
        for fn, role, title in [
            (job_status, "status", "Speech progress"),
            (job_result, "result", "Speech output"),
            (job_cancel, "cancel", "Cancel speech"),
        ]
    ]
    server = MCPServer(
        name="kokoro-studio",
        title="Kokoro Studio",
        version=VERSION,
        instructions=(
            "Local Kokoro-82M. Use list_voices, get_voice, save_voice and preview_speech. "
            "For emotion, sentiment and word-level intonation, call pitch_guide, then try settings.pitch "
            "with audition_speech in memory before saving. "
            "generate_speech accepts a voice_id and optional settings. Follow the handle "
            "with job_status and job_result. Read the alignment.json resource for per-phoneme "
            "lip sync in seconds from the start of audio.wav. Audio never plays automatically."
        ),
        extensions=[apps, JobProfile(companions)],
        log_level="WARNING",
    )

    # For initialize-era clients the MCP 2.3 SDK has no extensions slot on the wire.
    # Advertise the same fallback capability as YuE2, without altering modern discovery.
    lowlevel = server._lowlevel_server
    original = lowlevel.create_initialization_options

    def initialize(*args, **kwargs):
        kwargs["experimental_capabilities"] = {
            **(kwargs.get("experimental_capabilities") or {}),
            PROFILE: {"version": PROFILE_VERSION},
        }
        return original(*args, **kwargs)

    lowlevel.create_initialization_options = initialize

    @server.tool(meta={"ui": VISIBLE})
    async def list_voices() -> CallToolResult:
        """List saved voices, base presets, languages, cache status and phoneme alignment support."""
        saved = [{k: v[k] for k in ("voice_id", "name", "version", "mode")} for v in library.voices()]
        bases = await anyio.to_thread.run_sync(inventory)
        data = {
            "voices": saved,
            "base_voices": bases,
            "languages": LANGUAGES,
            "alignment": True,
            "pitch": True,
        }
        return answer(
            "Saved: "
            + ", ".join(f"{v['voice_id']}@{v['version']}" for v in saved)
            + "\nBase presets: "
            + ", ".join(v["id"] for v in bases)
            + "\nNew takes include alignment.json for lip sync. Use pitch_guide for expressive delivery.",
            data,
        )

    @server.tool(meta={"ui": VISIBLE})
    def get_voice(voice_id: str) -> CallToolResult:
        """Read the full reusable settings, sample and revision for reader, reader@1 or a base preset."""
        try:
            voice = library.voice(voice_id)
            return answer(json.dumps(voice, ensure_ascii=False), voice)
        except FileNotFoundError as exc:
            return error("not_found", str(exc))
        except ValueError as exc:
            return error("invalid_input", str(exc))

    @server.tool(meta={"ui": VISIBLE})
    async def save_voice(
        voice_id: str,
        settings: Settings | None = None,
        name: str = "",
        sample_text: str | None = None,
        mode: Mode | None = None,
        expected_version: int | None = None,
        from_take_id: str | None = None,
    ) -> CallToolResult:
        """Save a voice from complete settings, OR give from_take_id to copy a finished take's settings,
        mode and sample exactly. To append a revision, supply the current version from get_voice as
        expected_version. Old revisions remain accessible as id@version."""
        try:
            body = SaveVoice(
                voice_id=voice_id,
                name=name,
                settings=settings,
                sample_text=sample_text,
                mode=mode,
                expected_version=expected_version,
                from_take_id=from_take_id,
            )
            value = await anyio.to_thread.run_sync(library.save, body)
            return answer(
                f"Saved {value['voice_id']}@{value['version']}. Use it in generate_speech.", value
            )
        except FileNotFoundError as exc:
            return error("not_found", str(exc))
        except ValueError as exc:
            return error("invalid_input", readable(exc))

    @server.tool(meta={"ui": VISIBLE})
    async def preview_speech(
        text: str,
        voice_id: str | None = None,
        settings: Settings | None = None,
        mode: Mode | None = None,
    ) -> CallToolResult:
        """Check a script, pronunciation, speed, pauses and pitch cues. pitch_targets lists word labels, occurrences, sounds and 1-based passes. No model run."""
        try:
            body = SpeechRequest(text=text, voice_id=voice_id, settings=settings, mode=mode)
            value = await anyio.to_thread.run_sync(jobs.preview, body)
            summary = {**value["plan"], "pitch_targets": value["pitch_targets"]}
            if value["phoneme_pitch"]:
                summary["phoneme_pitch"] = value["phoneme_pitch"]
            return answer(json.dumps(summary, ensure_ascii=False), value)
        except (FileNotFoundError, ValueError) as exc:
            return error("invalid_input", readable(exc))

    def excerpt(text, voice_id, settings, mode, pass_index):
        req, _, _ = library.resolve(
            SpeechRequest(text=text, voice_id=voice_id, settings=settings, mode=mode)
        )
        return AuditionRequest(
            text=req.text, mode=req.mode, settings=req.settings, pass_index=pass_index
        )

    async def in_memory(body, *, trace=False):
        clip = jobs.audition(body, trace=trace)
        try:
            return await anyio.to_thread.run_sync(clip.result, abandon_on_cancel=True)
        finally:
            clip.cancel()

    @server.tool(meta={"ui": VISIBLE})
    async def pitch_guide(
        text: str | None = None,
        voice_id: str | None = None,
        settings: Settings | None = None,
        mode: Mode | None = None,
        pass_index: PassIndex = 1,
    ) -> CallToolResult:
        """Get direction for emotion, sentiment and intonation with presets and examples. With text, inspect one pass's natural and edited F0 in Hz before effects, without saving audio."""
        data = {"guidance": PITCH_HELP, "presets": PRESETS, "examples": PITCH_EXAMPLES}
        summary = json.dumps(data, ensure_ascii=False)
        if text is not None:
            try:
                body = excerpt(text, voice_id, settings, mode, pass_index)
                trace = await in_memory(body, trace=True)
                data["trace"] = trace
                summary += "\n" + json.dumps(
                    {
                        "targets": trace["targets"],
                        "warnings": trace["warnings"],
                        "edits": trace.get("edits", []),
                        "pass_index": pass_index,
                        "pass_count": trace["pass_count"],
                        "trace": "See structuredContent.trace. edges maps symbol offsets to frames. Ignore values below voiced_hz.",
                    },
                    ensure_ascii=False,
                )
            except (ValueError, FileNotFoundError) as exc:
                return error("invalid_input", readable(exc))
            except (OSError, RuntimeError) as exc:
                return error("unavailable", str(exc))
        return answer(summary, data)

    async def listen(body):
        audio = await in_memory(body)
        return CallToolResult(
            content=[AudioContent(data=base64.b64encode(audio).decode(), mime_type="audio/wav")]
        )

    @server.tool(meta={"ui": VISIBLE})
    async def audition_speech(
        text: str,
        voice_id: str | None = None,
        settings: Settings | None = None,
        mode: Mode | None = None,
        pass_index: PassIndex = 1,
    ) -> CallToolResult:
        """Audition one pass (default first) as an inline WAV with the same voice and settings.pitch as generate_speech. No take, job or file. For a natural comparison set pitch to []."""
        try:
            return await listen(excerpt(text, voice_id, settings, mode, pass_index))
        except (ValueError, FileNotFoundError) as exc:
            return error("invalid_input", readable(exc))
        except (OSError, RuntimeError) as exc:
            return error("unavailable", str(exc))

    @server.tool(meta={"ui": {"visibility": ["app"]}})
    async def audition_phonemes(
        text: str, settings: Settings, mode: Mode = "phonemes", pass_index: PassIndex | None = None
    ) -> CallToolResult:
        """Play a short selection in the Studio form without creating a job or saving a take."""
        try:
            return await listen(
                AuditionRequest(text=text, mode=mode, settings=settings, pass_index=pass_index)
            )
        except ValueError as exc:
            return error("invalid_input", readable(exc))
        except (OSError, RuntimeError) as exc:
            return error("unavailable", str(exc))

    @server.tool(meta={"ui": VISIBLE})
    def list_takes(
        query: str = "",
        limit: Annotated[int, Field(ge=1, le=100)] = 20,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> CallToolResult:
        """Find recent takes from UI and MCP, optionally filtered by project, text, title or voice."""
        takes = library.recent(limit, offset, query)
        return answer(
            "\n".join(f"{t['id']} · {t['title']} · {t['path']}" for t in takes) or "No matching takes.",
            {"takes": takes},
        )

    @server.tool(meta={"ui": VISIBLE})
    async def get_take(take_id: str) -> CallToolResult:
        """Fetch a saved take's audio, alignment (if present) and exact recipe after restarts."""
        return await result_for(take_id)

    def reader(file: str):
        async def read(take_id: str) -> bytes | str:
            data = await anyio.to_thread.run_sync(library.read, take_id, file)
            return data if file.endswith(".wav") else data.decode("utf-8")

        return read

    for file, (mime, _) in FILES.items():
        server.resource(f"kokoro://takes/{{take_id}}/{file}", name=file, mime_type=mime)(reader(file))
    return server
