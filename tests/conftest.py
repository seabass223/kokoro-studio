"""Fast fixtures. Only the real inference and FaceCue tests open the local Kokoro model."""

import hashlib
import threading
from pathlib import Path

import numpy as np
import pytest

from studio import engine as engine_module
from studio.dsp import TICK
from studio.engine import Engine
from studio.jobs import Jobs
from studio.library import Library


class TestRenderer(Engine):
    """Use the real render pipeline with a deterministic substitute for ONNX inference."""

    def __init__(self):
        super().__init__()
        self.model = self
        self.entered = threading.Event()
        self.gate = threading.Event()
        self.gate.set()
        self.salt = b""

    def infer(self, chunk, style):
        self.entered.set()
        assert self.gate.wait(timeout=10)
        seed = hashlib.sha256(chunk.model_dump_json().encode() + self.salt).digest()
        pcm = np.frombuffer(seed, dtype="<i2").astype(np.float32) / 65536
        ticks = np.array([6, *([1] * len(chunk.phonemes)), 6])
        return np.resize(pcm, ticks.sum() * TICK), ticks


@pytest.fixture
def engine(monkeypatch):
    monkeypatch.setattr(engine_module, "style_bank", lambda voice: np.zeros((510, 256), np.float32))
    monkeypatch.setattr(engine_module, "asset", lambda *args: Path(__file__))
    return TestRenderer()


@pytest.fixture
def library(tmp_path):
    return Library(tmp_path)


@pytest.fixture
def jobs(library, engine):
    queue = Jobs(library, engine)
    try:
        yield queue
    finally:
        engine.gate.set()
        queue.close()
