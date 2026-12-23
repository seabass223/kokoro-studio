"""Deterministic timing and finishing for Kokoro's native 24 kHz mono speech."""

import hashlib
import io
import math
import wave
from dataclasses import dataclass
from fractions import Fraction

import numpy as np
from scipy import ndimage, signal

from . import SAMPLE_RATE as SR
from .plan import Chunk, Mark
from .schema import NON_SPEECH, Settings

TICK = 600  # The v1 duration encoder runs at 40 Hz.
ONSET = 3 * TICK  # Acoustic onset leads the duration head in this graph.
MAX_SAMPLES = SR * 600


def wav_bytes(samples: np.ndarray, hz: int) -> bytes:
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setnchannels(1 if samples.ndim == 1 else samples.shape[1])
        wav.setsampwidth(2)
        wav.setframerate(hz)
        wav.writeframes(samples.astype("<i2", copy=False).tobytes())
    return stream.getvalue()


def _boundary(audio: np.ndarray, chunk: Chunk, clock: np.ndarray, pos: int) -> int:
    """Find a quiet splice inside the predicted punctuation/space interval."""
    if not set(chunk.phonemes[pos:]) - NON_SPEECH:
        return len(audio)
    last = pos
    while last < len(chunk.phonemes) and chunk.phonemes[last] in " ,;:.!?—…":
        last += 1
    mid = int((clock[pos] + clock[last]) // 2)
    lo = max(0, int(clock[pos]) - 240, mid - 1800)
    hi = min(len(audio), int(clock[last]) + 240, mid + 1800)
    if hi <= lo:
        return max(0, min(mid, len(audio)))
    energy = ndimage.uniform_filter1d(audio[lo:hi] ** 2, 240, mode="nearest")
    penalty = 1e-7 * np.linspace(-1, 1, hi - lo) ** 2
    return lo + int(np.argmin(energy + penalty))


def trim(
    audio: np.ndarray, ticks: np.ndarray, chunk: Chunk
) -> tuple[np.ndarray, list[tuple[Mark, int]], np.ndarray]:
    """Keep the splice points and token clock relative to the same trimmed clip."""
    peak = float(np.max(np.abs(audio)))
    active = np.flatnonzero(np.abs(audio) > min(0.009, peak * 0.05))
    if peak < 1e-5 or len(active) < 20:
        raise ValueError(f"Kokoro returned silence in sentence {chunk.sentence}. Check its phonemes.")
    start = max(0, int(active[0]) - 1800)
    end = min(len(audio), int(active[-1]) + 2300)
    clip = audio[start:end].copy()
    clock = np.cumsum(ticks, dtype=np.int64) * TICK - ONSET - start
    cuts = [(mark, _boundary(clip, chunk, clock, mark.position)) for mark in chunk.pauses]
    edge = min(len(clip) // 2, 1000)
    fade = np.linspace(0, 1, edge) ** 2
    clip[:edge] *= fade
    clip[-edge:] *= fade[::-1]
    # After the leading padding token, symbol i occupies clock[i] to clock[i+1].
    return clip, cuts, clock[:-1]


def resampling(settings: Settings) -> Fraction:
    return Fraction(settings.output_hz / (SR * settings.varispeed)).limit_denominator(10000)


def output_clock(settings: Settings):
    """Map absolute arranged samples to WAV frames, rounding only once per boundary."""
    ratio = resampling(settings)
    lead = round(settings.lead_ms * settings.output_hz / 1000)
    return lambda sample: lead + round(sample * ratio)


def source_samples(ms: int, settings: Settings) -> int:
    if settings.pause_clock == "source":
        return round(ms * SR / 1000)
    return round(ms * settings.output_hz / 1000 / float(resampling(settings)))


@dataclass
class Cue:
    mark: Mark
    estimate: int
    index: int


def arrange(source: np.ndarray, cues: list[Cue], passes: list[dict], settings: Settings):
    """Apply the pause plan to one unpaused, trimmed take. Report both timing domains."""
    peak = float(np.max(np.abs(source)))
    if not math.isfinite(peak) or peak < 1e-7:
        raise ValueError("No usable audio returned by Kokoro.")
    # Reproduce the original 16-bit speech print before the scene processing chain.
    if settings.normalize:
        printed = (source / peak * 29200).astype("<i2")
    else:
        printed = (source * (32767 / max(1, peak))).astype("<i2")
    checksum = hashlib.sha256(wav_bytes(printed, SR)).hexdigest()
    use_exact = checksum == settings.anchor_source_sha256
    if use_exact and settings.anchor_end_sample is not None:
        if settings.anchor_end_sample > len(printed):
            raise ValueError("Measured endpoint exceeds the source length.")
        printed = printed[: settings.anchor_end_sample]
    signal_in = printed.astype(np.float64) / 32768
    output_sample = output_clock(settings)
    pieces = []
    previous = extra = 0
    for cue in cues:
        mark = cue.mark
        measured = use_exact and mark.anchor_ms is not None
        cut = round(mark.anchor_ms * SR / 1000) if measured else cue.estimate
        if not previous <= cut <= len(signal_in):
            raise ValueError("Pause anchors must occur in order within the source recording.")
        gap = source_samples(mark.ms, settings)
        pieces.extend([signal_in[previous:cut], np.zeros(gap)])
        start_sample = output_sample(cut + extra)
        passes[cue.index]["pauses"].append(
            {
                "after": mark.after,
                "ms": mark.ms,
                "measured": measured,
                "source_sample": cut,
                "source_samples": gap,
                "sample": start_sample,
                "samples": output_sample(cut + extra + gap) - start_sample,
            }
        )
        previous, extra = cut, extra + gap
    pieces.append(signal_in[previous:])
    previous_extra = 0
    for part in passes:
        part["start_sample"] = output_sample(part["source_sample"] + previous_extra)
        previous_extra += sum(p["source_samples"] for p in part["pauses"])
    # Short raised cosines keep the edits click-free. Avoid touching a tiny adjoining fragment twice.
    for piece in pieces[::2]:
        n = min(int(0.009 * SR), len(piece) // 2)
        if n:
            fade = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n))
            piece[:n] *= fade
            piece[-n:] *= fade[::-1]
    return np.concatenate(pieces), checksum


def highpass(audio: np.ndarray, hz: int, sample_rate: int = SR) -> np.ndarray:
    sos = signal.butter(2, hz, btype="highpass", fs=sample_rate, output="sos")
    return signal.sosfiltfilt(sos, audio)


def deess(audio: np.ndarray, depth: float) -> np.ndarray:
    """Dynamic high-band reduction with a 9 ms RMS detector and a 50% attenuation ceiling."""
    highs = highpass(audio, 4300)
    level = ndimage.gaussian_filter1d(highs * highs, SR * 0.009) ** 0.5
    return audio - highs * np.clip((level - 0.018) * 9, 0, 0.50) * depth


def _room_response(hz: int, seed: int) -> np.ndarray:
    """A short, diffuse stereo room with four distinct early reflections."""
    rng = np.random.default_rng(seed)
    noise = rng.normal(0, 1, hz // 2)
    t = np.arange(len(noise)) / hz
    band = signal.butter(2, [180, 6300], btype="bandpass", fs=hz, output="sos")
    impulse = signal.sosfiltfilt(band, noise) * np.exp(-t * 22) * np.clip((t - 0.018) * 110, 0, 1)
    impulse *= 0.096 / np.linalg.norm(impulse)
    for delay, gain in ((0.013, 0.039), (0.025, 0.035), (0.033, 0.026), (0.053, 0.02)):
        impulse[int(hz * (delay + rng.uniform(-0.002, 0.002)))] += gain
    return impulse


def _reflections(mono: np.ndarray, settings: Settings) -> np.ndarray:
    hz = settings.output_hz
    dry = mono.astype(np.float64) / 32768
    wet = np.zeros((len(dry) + hz // 2 - 1, 2), dtype=np.float32)
    for channel in (0, 1):
        impulse = _room_response(hz, settings.room_seed + channel)
        wet[:, channel] = signal.oaconvolve(dry, impulse) * (settings.room / 0.12)
        wet[: len(dry), channel] += dry
    return wet


def _level(audio, normalize: bool, gain_db: float):
    peak = float(np.max(np.abs(audio)))
    if not math.isfinite(peak) or peak < 1e-7:
        raise ValueError("No usable signal after finishing.")
    target = (30490 if normalize else peak * 32767) * 10 ** (gain_db / 20)
    limit = min(target, 32767)
    pcm = (limit * audio / peak).astype("<i2")
    return pcm, round(20 * math.log10(target / limit), 2)


def _peaks(pcm: np.ndarray) -> list[float]:
    return [round(float(np.max(np.abs(x))) / 32767, 4) for x in np.array_split(pcm, 320) if x.size]


def mix(audio: np.ndarray, settings: Settings):
    if settings.highpass_hz:
        audio = highpass(audio, settings.highpass_hz)
    if settings.deess:
        audio = deess(audio, settings.deess)
    ratio = resampling(settings)
    hz = settings.output_hz
    speech = signal.resample_poly(audio, ratio.numerator, ratio.denominator)
    speech = np.pad(speech, (round(settings.lead_ms * hz / 1000), round(settings.tail_ms * hz / 1000)))
    mono = None
    if not settings.room:
        pcm, reduction = _level(speech, settings.normalize, settings.gain_db)
    else:
        # Keep a clean mono stem alongside the stereo mix. Only the room uses random numbers.
        mono, _ = _level(speech, settings.normalize, 0)
        wet = _reflections(mono, settings)
        pcm, reduction = _level(wet, settings.normalize, settings.gain_db)
    return pcm, mono, reduction


def finish(audio: np.ndarray, settings: Settings) -> tuple[dict[str, bytes], dict]:
    pcm, mono, reduction = mix(audio, settings)
    hz = settings.output_hz
    ratio = resampling(settings)
    dry_peaks = None
    files = {}
    if mono is not None:
        files = {"dry.wav": wav_bytes(mono, hz)}
        dry_peaks = _peaks(mono)
    files["audio.wav"] = wav_bytes(pcm, hz)
    peak = float(np.max(np.abs(pcm))) / 32767
    stats = {
        "samples": len(pcm),
        "sample_rate": hz,
        "channels": 2 if settings.room else 1,
        "seconds": round(len(pcm) / hz, 6),
        "dry_seconds": round(len(mono if mono is not None else pcm) / hz, 6),
        "peak_dbfs": round(20 * math.log10(max(peak, 1e-9)), 3),
        "gain_reduction_db": reduction,
        "pitch_change_semitones": round(12 * math.log2(settings.varispeed), 4),
        "resample_ratio": [ratio.numerator, ratio.denominator],
        "peaks": _peaks(pcm),
        "dry_peaks": dry_peaks,
    }
    return files, stats
