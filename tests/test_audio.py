import io
import wave

import numpy as np
import pytest

from studio import SAMPLE_RATE as SR
from studio.dsp import Cue, arrange, deess, finish, highpass, source_samples
from studio.plan import Mark
from studio.schema import Settings


def tone(frequency):
    return 0.48 * np.sin(2 * np.pi * frequency * np.arange(SR) / SR)


def read_pcm(data):
    with wave.open(io.BytesIO(data), "rb") as wav:
        assert wav.getsampwidth() == 2
        return wav.getframerate(), np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").reshape(
            -1, wav.getnchannels()
        )


def test_resampling_peak_and_two_clocks():
    s = Settings(varispeed=0.98, lead_ms=125, tail_ms=50, output_hz=48000, normalize=True)
    assert source_samples(1000, s) == 23520
    assert source_samples(1000, Settings(pause_clock="source", varispeed=0.98)) == 24000
    files, stats = finish(tone(500), s)
    hz, signal = read_pcm(files["audio.wav"])
    assert hz == 48000 and signal.shape == (int(np.ceil(hz / 0.98)) + 8400, 1)
    assert signal[:6000].max() == 0 and signal[-2400:].max() == 0
    assert np.max(np.abs(signal)) in (30489, 30490)
    assert stats["pitch_change_semitones"] == pytest.approx(-0.350, abs=0.002)
    middle = signal[7000:55000, 0]
    assert np.argmax(abs(np.fft.rfft(middle))) == 490
    assert stats["sample_rate"] == hz
    assert len(files) == 1


def test_room_repeatable_seed_changes_mix_only():
    base = Settings(room=0.12, room_seed=100, highpass_hz=75, deess=0.7)
    first, stats = finish(tone(300), base)
    assert finish(tone(300), base)[0] == first
    other, _ = finish(tone(300), base.model_copy(update={"room_seed": 5}))
    assert other["dry.wav"] == first["dry.wav"] and first["audio.wav"] != other["audio.wav"]
    assert read_pcm(first["dry.wav"])[1].shape == (SR, 1)
    stereo = read_pcm(first["audio.wav"])[1]
    assert stats["channels"] == 2 and stereo.shape == (SR + SR // 2 - 1, 2)
    assert np.any(stereo[:, 0] != stereo[:, 1])
    limited, info = finish(tone(300), Settings(gain_db=12, normalize=True))
    assert info["gain_reduction_db"] > 10
    assert np.max(np.abs(read_pcm(limited["audio.wav"])[1])) == 32767


def test_filters_target_rumble_and_sibilance():
    assert np.std(highpass(tone(24), 90)) < 0.01
    assert np.std(highpass(tone(1000), 90)) > 0.32
    assert np.std(deess(tone(6800), 1)) < 0.24
    assert np.std(deess(tone(200), 1)) > 0.32


def test_measured_anchors_only_for_identical_source():
    source = tone(440)
    cue = Cue(Mark(position=1, after="hi", ms=125, anchor_ms=400), 6000, 0)

    def run(a, s):
        parts = [{"source_sample": 0, "pauses": []}]
        y, digest = arrange(a, [cue], parts, s)
        return y, digest, parts[0]["pauses"][0]

    y, sha, entry = run(source, Settings())
    assert entry["source_sample"] == 6000 and not entry["measured"]
    assert len(y) == 27000 and not y[6000:9000].any()
    measured = Settings(anchor_source_sha256=sha, anchor_end_sample=23500)
    y, _, entry = run(source, measured)
    assert entry["source_sample"] == 9600 and entry["measured"]
    assert len(y) == 26500 and not y[9600:12600].any()
    y, _, entry = run(source * 0.9, measured)
    assert entry["source_sample"] == 6000 and not entry["measured"] and len(y) == 27000
