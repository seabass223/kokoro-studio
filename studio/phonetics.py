"""Text to Kokoro v1 symbols. eSpeak supplies phonemes only, never the audio."""

import ctypes as ct
import re
import threading
import unicodedata
from functools import lru_cache

from .schema import SYMBOLS, check_phones

_LOCK = threading.Lock()
# The library accepts short voice names, not every locale alias.
_NAMES = {"en-gb": "en", "fr-fr": "fr"}
_TIED = {
    "a^ɪ": "I",
    "a^ʊ": "W",
    "e^ɪ": "A",
    "o^ʊ": "O",
    "ə^ʊ": "Q",
    "ɔ^ɪ": "Y",
    "d^ʒ": "ʤ",
    "t^ʃ": "ʧ",
    "d^z": "ʣ",
    "t^s": "ʦ",
    "s^s": "S",
    "ə^l": "ᵊl",
}
_ALIASES = {
    "g": "ɡ",
    "ɫ": "l",
    "ɬ": "l",
    "ɝ": "ɜɹ",
    "ɘ": "ə",
    "ɱ": "m",
    "ɣ": "ɣ",
    "ɦ": "h",
    "ʐ": "ʒ",
    "ʑ": "ʒ",
    "ɟ": "ɟ",
    "ʏ": "y",
    "ʉ": "u",
    "ɶ": "œ",
    "ɽ": "ɽ",
    "ɢ": "ɡ",
    "ɢ̆": "ɡ",
    "ɭ": "l",
    "ɠ": "ɡ",
    "ʀ": "ʁ",
    "ɒ": "ɒ",
}


@lru_cache(maxsize=1)
def _library():
    # The desktop, raw phonemes and saved plans can run without the text phonemizer.
    import espeakng_loader

    lib = ct.CDLL(espeakng_loader.get_library_path())
    lib.espeak_Initialize.argtypes = [ct.c_int, ct.c_int, ct.c_char_p, ct.c_int]
    lib.espeak_SetVoiceByName.argtypes = [ct.c_char_p]
    lib.espeak_TextToPhonemes.argtypes = [ct.POINTER(ct.c_char_p), ct.c_int, ct.c_int]
    lib.espeak_TextToPhonemes.restype = ct.c_char_p
    # Synchronous mode, no audio device. DONT_EXIT turns missing data into an error.
    if lib.espeak_Initialize(2, 0, espeakng_loader.get_data_path().encode(), 0x8000) <= 0:
        raise RuntimeError("The eSpeak NG data could not be loaded.")
    return lib


def _ipa(text: str, language: str) -> str:
    # The native voice selection and return buffer are process-global.
    with _LOCK:
        try:
            lib = _library()
        except (ImportError, OSError, RuntimeError) as exc:
            raise RuntimeError(
                f"Text pronunciation needs eSpeak NG. {exc}\n"
                "Run Install.cmd from your Windows account and restart Studio, "
                "or use phonemes mode."
            ) from exc
        if lib.espeak_SetVoiceByName(_NAMES.get(language, language).encode()) != 0:
            raise ValueError(f"No phonemizer for {language}. Use phonemes mode.")
        pointer = ct.c_char_p(text.encode())
        output = []
        # UTF-8 text, IPA mode with ^ tying the component sounds of a single phone.
        while pointer.value:
            previous = pointer.value
            value = lib.espeak_TextToPhonemes(ct.byref(pointer), 1, 2 | 0x80 | (ord("^") << 8))
            if value is None or previous == pointer.value:
                raise ValueError("Could not pronounce this text. Try a pronunciation override.")
            output.append(value.decode())
    return " ".join(output)


@lru_cache(maxsize=1024)
def transcribe(text: str, language: str) -> str:
    if language in {"ja", "zh"}:
        raise ValueError(
            "For Japanese and Mandarin, switch to phonemes mode and use Kokoro v1 symbols."
        )
    if "\0" in text:
        raise ValueError("Remove null characters from the script.")
    phones = re.sub(r"\([a-z-]+\)", "", _ipa(text, language))
    for pair, char in _TIED.items():
        phones = phones.replace(pair, char)
    phones = re.sub(r"(\S)\u0329", r"ᵊ\1", phones)
    phones = phones.replace("^", "").replace("-", "")
    if language == "en-us":
        phones = phones.replace("ɜːɹ", "ɜɹ").replace("ɜː", "ɜɹ").replace("ː", "")
    if language.startswith("en-"):
        phones = phones.replace("ɾ", "T").replace("ʔ", "t").replace("ɐ", "ə")
    # Preserve contrastive nasalization. Drop only phonetic diacritics absent in Kokoro v1.
    phones = "".join(
        _ALIASES.get(c, c)
        for c in unicodedata.normalize("NFD", phones)
        if c in SYMBOLS or not unicodedata.combining(c)
    )
    phones = " ".join(phones.split())
    if not phones:
        raise ValueError(f"Nothing pronounceable in {text[:60]!r}. Spell it out or supply phonemes.")
    return check_phones(phones)
