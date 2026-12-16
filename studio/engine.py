"""One CPU inference per phrase, conditioned on one blended style vector."""

import hashlib
import json
from collections.abc import Callable
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, version

import numpy as np

from . import VERSION
from .alignment import alignment_bytes
from .catalog import CONFIG, MODEL, MODEL_SHA256, NETWORK, REVISIONS, asset, digest, voice_file
from .dsp import MAX_SAMPLES, TICK, Cue, arrange, finish, source_samples, trim
from .plan import Chunk, Plan
from .schema import SYMBOLS, Settings

Notify = Callable[[str, float, str], None]


def _package_versions() -> dict[str, str]:
    packages = {name: version(name) for name in ("onnxruntime", "numpy", "scipy")}
    # A missing or unreadable phonemizer must not prevent saving a raw or replayed take.
    try:
        espeak_version = version("espeakng-loader")
    except (PackageNotFoundError, PermissionError):
        espeak_version = None
    # Python 3.12 can return None for an unreadable METADATA file.
    packages["espeakng-loader"] = espeak_version or "unavailable"
    return packages


@lru_cache(maxsize=54)
def style_bank(voice: str) -> np.ndarray:
    values = np.fromfile(asset(MODEL, voice_file(voice)), dtype="<f4")
    if values.size != 510 * 256 or not np.isfinite(values).all():
        raise RuntimeError(f"Invalid Kokoro bank for {voice}. Check the shared cache.")
    values.flags.writeable = False
    return values.reshape(510, 256)


def blend_style(ratios: dict[str, float], row: int) -> np.ndarray:
    # Reproduce native float32 mixing. Largest ratio first, ID as a stable tie-breaker.
    if not 1 <= row <= 510:
        raise ValueError("Style row must be between 1 and 510.")
    style = np.zeros(256, np.float32)
    for voice, ratio in sorted(ratios.items(), key=lambda item: (-item[1], item[0])):
        style += style_bank(voice)[row - 1] * ratio
    return style.reshape(1, 256)


class Kokoro:
    def __init__(self):
        import onnx
        import onnxruntime as ort

        self.vocab = json.loads(asset(CONFIG, "config.json").read_text("utf-8"))["vocab"]
        if set(self.vocab) != SYMBOLS:
            raise RuntimeError("Kokoro vocabulary does not match the pinned version.")
        model = asset(MODEL, NETWORK)
        if digest(model) != MODEL_SHA256:
            raise RuntimeError("Kokoro graph failed SHA-256 verification. Check the shared cache.")
        graph = onnx.load(model, load_external_data=False)
        clocks = [
            n.input[0]
            for n in graph.graph.node
            if n.name == "/encoder/CumSum" and n.op_type == "CumSum"
        ]
        if len(clocks) != 1:
            raise RuntimeError("Missing duration predictor in Kokoro v1.")
        # Observe durations from the same pass. Never rewrite the cached graph.
        self.duration = clocks[0]
        graph.graph.output.append(
            onnx.helper.make_tensor_value_info(self.duration, onnx.TensorProto.INT64, [None])
        )
        options = ort.SessionOptions()
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        options.use_deterministic_compute = True
        options.log_severity_level = 3
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(
            graph.SerializeToString(), sess_options=options, providers=["CPUExecutionProvider"]
        )

    def infer(self, chunk: Chunk, style: np.ndarray):
        ids = [0, *(self.vocab[c] for c in chunk.phonemes), 0]
        if not 3 <= len(ids) <= 512:
            raise ValueError("A Kokoro pass requires 1–510 phoneme symbols.")
        audio, ticks = self.session.run(
            ["waveform", self.duration],
            {
                "input_ids": np.array([ids], np.int64),
                "style": style,
                "speed": np.array([chunk.speed], np.float32),
            },
        )
        audio, ticks = audio.ravel(), ticks.ravel()
        if (
            not np.isfinite(audio).all()
            or len(ticks) != len(ids)
            or min(ticks) < 1
            or abs(len(audio) - int(ticks.sum()) * TICK) > TICK
        ):
            raise RuntimeError("Kokoro returned invalid audio or timing data.")
        return audio, ticks


class Engine:
    """Owned by the shared queue's one worker. Loading is lazy for UI and MCP discovery."""

    def __init__(self):
        self.model: Kokoro | None = None

    def render(self, plan: Plan, settings: Settings, notify: Notify) -> tuple[dict[str, bytes], dict]:
        notify("loading", 0.04, "Loading Kokoro-82M")
        if self.model is None:
            self.model = Kokoro()
        ratios = settings.ratios
        voice_hashes = {}
        for i, name in enumerate(ratios):
            notify("loading", 0.08 + 0.06 * i / len(ratios), f"Loading {name}")
            style_bank(name)
            voice_hashes[name] = digest(asset(MODEL, voice_file(name)))
        parts = []
        clocks = []
        cues = []
        cursor = 0
        passes = []
        for i, chunk in enumerate(plan.chunks):
            notify(
                "synthesizing",
                0.15 + 0.74 * i / len(plan.chunks),
                f"Synthesizing pass {i + 1} of {len(plan.chunks)}",
            )
            row = settings.style_row or len(chunk.phonemes)
            style = blend_style(ratios, row)
            audio, ticks = self.model.infer(chunk, style)
            timed, cuts, clock = trim(audio, ticks, chunk)
            clocks.append(clock)
            if i and chunk.sentence != plan.chunks[i - 1].sentence:
                parts.append(np.zeros(source_samples(settings.gap_ms, settings)))
                cursor += len(parts[-1])
            passes.append(
                {
                    "sentence": chunk.sentence,
                    "source_sample": cursor,
                    "source_samples": len(timed),
                    "style_row": row,
                    "style_sha256": hashlib.sha256(style.tobytes()).hexdigest(),
                    "pauses": [],
                }
            )
            cues.extend(Cue(mark, cursor + cut, i) for mark, cut in cuts)
            parts.append(timed)
            cursor += len(timed)
            if cursor > MAX_SAMPLES:
                raise ValueError("The render exceeded 10 minutes. Split the script into smaller takes.")
        notify("finishing", 0.91, "Applying finishing controls")
        source = np.concatenate(parts, dtype=np.float64)
        arranged, checksum = arrange(source, cues, passes, settings)
        del source, parts
        files, stats = finish(arranged, settings)
        files["alignment.json"] = alignment_bytes(plan, clocks, passes, len(arranged), settings)
        return files, {
            "source_sha256": checksum,
            "file_hashes": {k: hashlib.sha256(v).hexdigest() for k, v in files.items()},
            "studio_version": VERSION,
            "revisions": REVISIONS,
            "network": NETWORK,
            "model_sha256": MODEL_SHA256,
            "config_sha256": digest(asset(CONFIG, "config.json")),
            "voice_sha256": voice_hashes,
            "ratios": ratios,
            "passes": passes,
            "packages": _package_versions(),
            "audio": stats,
            "wav_sha256": hashlib.sha256(files["audio.wav"]).hexdigest(),
        }
