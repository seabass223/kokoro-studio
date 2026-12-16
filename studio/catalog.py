"""Pinned model assets. Hugging Face owns the cache, including voice banks."""

import hashlib
import os
import uuid
from functools import lru_cache
from pathlib import Path

from huggingface_hub import hf_hub_download, try_to_load_from_cache
from huggingface_hub.constants import HF_HUB_CACHE

MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX"
CONFIG = "hexgrad/Kokoro-82M"
REVISIONS = {
    MODEL: "1939ad2a8e416c0acfeecc08a694d14ef25f2231",
    CONFIG: "f3ff3571791e39611d31c381e3a41a3af07b4987",
}
NETWORK = "onnx/model_quantized.onnx"
MODEL_SHA256 = "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478"
LANGUAGES = {
    "en-us": "American English",
    "en-gb": "British English",
    "es": "Spanish",
    "fr-fr": "French",
    "hi": "Hindi",
    "it": "Italian",
    "pt-br": "Brazilian Portuguese",
    "ja": "Japanese",
    "zh": "Mandarin",
}
PREFIXES = dict(zip("abefhipjz", LANGUAGES, strict=True))
BANKS = {
    "af": "heart sarah bella alloy aoede jessica kore nicole nova river sky",
    "am": "fenrir michael adam echo eric liam onyx puck santa",
    "bf": "alice emma isabella lily",
    "bm": "daniel fable george lewis",
    "ef": "dora",
    "em": "alex santa",
    "ff": "siwis",
    "hf": "alpha beta",
    "hm": "omega psi",
    "if": "sara",
    "im": "nicola",
    "pf": "dora",
    "pm": "alex santa",
    "jf": "alpha gongitsune nezumi tebukuro",
    "jm": "kumo",
    "zf": "xiaobei xiaoni xiaoxiao xiaoyi",
    "zm": "yunjian yunxi yunxia yunyang",
}
VOICES = {
    f"{prefix}_{name}": PREFIXES[prefix[0]] for prefix, names in BANKS.items() for name in names.split()
}
STARTERS = ("af_heart", "af_sarah", "af_bella", "am_fenrir", "am_michael")


def voice_file(voice: str) -> str:
    if voice not in VOICES:
        raise ValueError(f"Unknown Kokoro voice {voice!r}. Use list_voices for available IDs.")
    return f"voices/{voice}.bin"


def cached(repo: str, file: str) -> bool:
    return isinstance(try_to_load_from_cache(repo, file, revision=REVISIONS[repo]), str)


def model_ready() -> bool:
    return cached(CONFIG, "config.json") and cached(MODEL, NETWORK)


def check_download_location():
    # A machine with a missing user environment must never silently re-home weights to C:.
    if os.name == "nt":
        cache = Path(HF_HUB_CACHE).resolve()
        if cache.drive.lower() != "a:":
            raise RuntimeError(
                "Model download blocked. Check HF_HOME with devstore status and restart Studio."
            )
        # On Windows os.access(W_OK) only checks the read-only attribute. A cache with
        # read-only ACLs can otherwise cause repeated retries in temporary-file creation.
        try:
            cache.mkdir(parents=True, exist_ok=True)
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_TEMPORARY
            os.close(os.open(cache / f".kokoro-check-{uuid.uuid4().hex}", flags))
        except OSError as exc:
            raise RuntimeError(
                "The shared Hugging Face cache is read-only. Use a cached preset or run "
                "studio.py fetch --all-voices from a shell with write access to the cache."
            ) from exc


@lru_cache(maxsize=64)
def asset(repo: str, file: str) -> Path:
    local = cached(repo, file)
    if not local:
        check_download_location()
    try:
        path = hf_hub_download(
            repo, file, revision=REVISIONS[repo], token=False, local_files_only=local
        )
    except Exception as exc:
        raise RuntimeError(
            f"Could not load {file} from the shared Hugging Face cache. "
            "Check connectivity and cache permissions, then run the fetch command."
        ) from exc
    return Path(path)


@lru_cache(maxsize=64)
def digest(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inventory() -> list[dict]:
    return [
        {
            "id": voice,
            "name": voice[3:].capitalize(),
            "language": language,
            "cached": cached(MODEL, voice_file(voice)),
        }
        for voice, language in VOICES.items()
    ]
