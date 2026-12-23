"""The single voice and render contract used by the UI, MCP tools and CLI."""

import math
import re
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .catalog import VOICES

Speed = Annotated[float, Field(ge=0.5, le=2.0)]
Ratio = Annotated[float, Field(ge=0, le=1_000_000)]
Word = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Phones = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=510)]
Mode = Literal["text", "phonemes"]
Language = Literal["en-us", "en-gb", "es", "fr-fr", "hi", "it", "pt-br", "ja", "zh"]
ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,63}$"
VoiceId = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=80)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]
Script = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)]
# Kokoro v1 vocabulary, excluding padding. Checked against the pinned config at inference.
PUNCTUATION = ';:,.!?—…"()“”'
SYMBOLS = frozenset(
    PUNCTUATION + " ̃ʣʥʦʨᵝꭧAIOQSTWYᵊabcdefhijklmnopqrstuvwxyz"
    "ɑɐɒæβɔɕçɖðʤəɚɛɜɟɡɥɨɪʝɯɰŋɳɲɴøɸθœɹɾɻʁɽʂʃʈʧʊʋʌɣɤχʎʒʔˈˌːʰʲ↓→↗↘ᵻ"
)
NON_SPEECH = frozenset(PUNCTUATION + " ˈˌːʰʲ̃↓→↗↘")


def key(s: str) -> str:
    return " ".join(s.replace("’", "'").casefold().split())


def check_phones(value: str) -> str:
    # No lossy sanitization of hand-written transcriptions.
    bad = sorted(set(value) - SYMBOLS)
    if bad:
        raise ValueError(
            f"Unknown Kokoro symbol(s) {', '.join(repr(c) for c in bad)}. "
            "Use ɡ for hard g, I for aɪ, O for oʊ and ˈ for primary stress."
        )
    if not set(value) - NON_SPEECH or re.search(r"[ˈˌ](?:$|[ˈˌ\s.,!?])", value):
        raise ValueError(f"Expected phonemes with stress before a sound, got {value!r}.")
    return value


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)


class Pause(Contract):
    after: Word = Field(
        description="Word or consecutive words. Matching ignores case and curly apostrophes."
    )
    ms: int = Field(ge=1, le=10000, description="Extra silence in milliseconds on pause_clock.")
    occurrence: int = Field(default=1, ge=1, le=6000, description="Which match, starting at 1.")
    anchor_ms: int | None = Field(
        default=None,
        ge=0,
        le=600000,
        description="Optional measured point on the unpaused WAV. Requires an exact anchor_source_sha256 match.",
    )


PitchPreset = Literal["question", "fall", "emphasis", "soften", "excited", "uncertain"]
Semitones = Annotated[float, Field(ge=-6, le=6)]


class PitchCue(Contract):
    """Shape a single word or a range of sounds in it. Choose a preset OR custom points."""

    word: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=510)] = (
        Field(
            description="One label from preview_speech. Text ignores case. Raw phonemes match exactly, e.g. mˈun."
        )
    )
    occurrence: int = Field(default=1, ge=1, le=6000, description="Match number in the script, from 1.")
    phone_start: int | None = Field(
        default=None,
        ge=1,
        le=510,
        description="Optional first sound, 1-based. Stress marks do not count.",
    )
    phone_end: int | None = Field(
        default=None, ge=1, le=510, description="Inclusive last sound. Omit to edit only phone_start."
    )
    preset: PitchPreset | None = Field(
        default=None,
        description="question lifts the end, fall resolves, emphasis peaks, soften eases down, excited lifts, uncertain dips then rises.",
    )
    points: list[Semitones] | None = Field(
        default=None,
        min_length=2,
        max_length=9,
        description="Instead of preset, give evenly spaced semitone targets relative to the starting pitch, e.g. [0,0,1,3,5].",
    )
    strength: float = Field(
        default=1.0,
        ge=0,
        le=1,
        description="Blend with the natural pitch. Try 0.5 for subtle emotion, 1 for the full curve.",
    )

    @model_validator(mode="after")
    def validate_curve(self) -> Self:
        if (self.preset is None) == (self.points is None):
            raise ValueError("Choose either a pitch preset or custom points.")
        if self.phone_end is not None and (
            self.phone_start is None or self.phone_end < self.phone_start
        ):
            raise ValueError("Set phone_start before or equal to phone_end.")
        return self


class Settings(Contract):
    """Omitted fields inherit from the selected voice. A supplied map or list replaces that field."""

    blend: dict[str, Ratio] = Field(
        default_factory=lambda: {"af_heart": 1.0},
        min_length=1,
        max_length=54,
        description="Kokoro ID to relative weight. Example {af_heart:60,af_sarah:25,af_bella:15}.",
    )
    language: Language = Field(
        default="en-us", description="Pronunciation language. ja and zh require raw phonemes."
    )
    speed: Speed = Field(
        default=1.0,
        description="Speed multiplier, 1 = 100%. Setting speed alone clears inherited sentence speeds.",
    )
    sentence_speeds: list[Speed | None] = Field(
        default_factory=list,
        max_length=256,
        description="Per sentence or raw line, e.g. [0.95,1.05]. Null or missing uses speed.",
    )
    style_row: int | None = Field(
        default=None,
        ge=1,
        le=510,
        description="Optional fixed 1-based style row. Automatic uses the chunk's phoneme count.",
    )
    pronunciations: dict[Word, Phones] = Field(
        default_factory=dict,
        max_length=256,
        description='Word or phrase to Kokoro phonemes, for example {"I\'d":"ˈId","to":"tə"}.',
    )
    pauses: list[Pause] = Field(
        default_factory=list,
        max_length=256,
        description="Additional pauses in text mode. Unmatched cues are reported and skipped.",
    )
    pitch: list[PitchCue] = Field(
        default_factory=list,
        max_length=256,
        description='Word-level intonation for emotion and sentiment. Example [{"word":"moon","preset":"question"}]. One cue per occurrence. Use pitch_guide for direction and [] to clear.',
    )
    gap_ms: int = Field(
        default=120, ge=0, le=10000, description="Additional silence between sentences."
    )
    lead_ms: int = Field(default=0, ge=0, le=10000)
    tail_ms: int = Field(default=0, ge=0, le=10000)
    pause_clock: Literal["output", "source"] = Field(
        default="output",
        description="Interpret pauses and line gaps in output or pre-varispeed milliseconds.",
    )
    anchor_source_sha256: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
        description="Only use measured pause anchors if the pre-effects source WAV matches this checksum.",
    )
    anchor_end_sample: int | None = Field(
        default=None,
        ge=32,
        le=14400000,
        description="Exclusive 24 kHz endpoint for measured source timing. Ignored on other recordings.",
    )
    output_hz: Literal[24000, 48000] = Field(default=24000, description="Final WAV sample rate.")
    room_seed: int = Field(
        default=5400,
        ge=0,
        le=2147483647,
        description="Seed for the two reproducible room impulse responses. Does not affect the model.",
    )
    varispeed: Speed = Field(
        default=1.0, description="Final resampling multiplier, changes pitch and tempo together."
    )
    highpass_hz: int = Field(default=0, ge=0, le=350, description="Low cut in Hz, 0 disables.")
    deess: float = Field(
        default=0, ge=0, le=1, description="Dynamic high-band reduction, 0 off to 1 strongest."
    )
    room: float = Field(
        default=0,
        ge=0,
        le=1,
        description="Stereo room level, 0 off to 1 strongest. Also returns the mono stem.",
    )
    gain_db: float = Field(
        default=0, ge=-36, le=12, description="Output gain in dB, with peak protection."
    )
    normalize: bool = Field(
        default=False, description="Normalize to 30490 PCM peak (about -0.63 dBFS) before gain."
    )

    @field_validator("blend")
    @classmethod
    def known_voices(cls, blend: dict[str, float]) -> dict[str, float]:
        unknown = sorted(set(blend) - VOICES.keys())
        if unknown:
            raise ValueError("Unknown base voices " + ", ".join(unknown) + ". Use list_voices.")
        if math.fsum(blend.values()) <= 0:
            raise ValueError("Give at least one voice a positive weight.")
        return blend

    @field_validator("pronunciations")
    @classmethod
    def validate_dictionary(cls, entries: dict[str, str]) -> dict[str, str]:
        if len({key(word) for word in entries}) != len(entries):
            raise ValueError("Each pronunciation needs a unique word or phrase.")
        for word, value in entries.items():
            if "[" in word or "]" in word:
                raise ValueError("Use plain words for pronunciation keys.")
            check_phones(value)
        return entries

    @field_validator("pauses")
    @classmethod
    def unique_cues(cls, cues: list[Pause]) -> list[Pause]:
        if len({(key(p.after), p.occurrence) for p in cues}) != len(cues):
            raise ValueError("Use one pause per word occurrence.")
        return cues

    @model_validator(mode="after")
    def validate_anchors(self) -> Self:
        if not self.anchor_source_sha256 and (
            self.anchor_end_sample or any(p.anchor_ms is not None for p in self.pauses)
        ):
            raise ValueError("Measured pauses require the recipe's anchor_source_sha256.")
        return self

    def overrides(self) -> dict:
        """Only specified fields override a preset. Match the all-lines control in both UIs."""
        patch = self.model_dump(exclude_unset=True)
        if "speed" in patch:
            patch.setdefault("sentence_speeds", [])
        return patch

    @property
    def ratios(self) -> dict[str, float]:
        total = math.fsum(self.blend.values())
        return {
            name: weight / total
            for name, weight in sorted(self.blend.items(), key=lambda item: (-item[1], item[0]))
            if weight
        }


class VoiceIdentity(Contract):
    voice_id: VoiceId
    name: Title = ""

    @field_validator("voice_id")
    @classmethod
    def validate_id(cls, value: str) -> str:
        if not re.fullmatch(ID_PATTERN, value):
            raise ValueError(
                "Use 1–64 letters, numbers, hyphens or underscores, starting with a letter or number."
            )
        return value


class Voice(VoiceIdentity):
    settings: Settings
    sample_text: Script | None = None
    mode: Mode = "text"


class SaveVoice(VoiceIdentity):
    settings: Settings | None = None
    sample_text: Script | None = None
    mode: Mode | None = None
    from_take_id: str | None = Field(
        default=None,
        pattern=r"^take_[0-9a-f]{32}$",
        description="Save the complete voice, mode and script from a completed take.",
    )
    expected_version: int | None = Field(
        default=None,
        ge=1,
        description="Omit when creating. Supply the current version to append a revision.",
    )

    @field_validator("voice_id")
    @classmethod
    def protect_builtin(cls, value: str) -> str:
        if value in VOICES:
            raise ValueError("Base voice IDs are reserved. Choose a custom ID.")
        return value

    @model_validator(mode="after")
    def check_source(self) -> Self:
        if self.from_take_id:
            if any(x is not None for x in (self.settings, self.mode, self.sample_text)):
                raise ValueError(
                    "A take supplies its own settings, mode and sample text. Omit those fields."
                )
        elif self.settings is None:
            raise ValueError("Give the complete settings or a from_take_id.")
        return self


class AuditionRequest(Contract):
    """A short excerpt with the editor's live settings. No saved voice or take lookup."""

    text: Script
    mode: Mode = "phonemes"
    settings: Settings
    pass_index: int | None = Field(
        default=None,
        ge=1,
        le=256,
        description="Optional 1-based pass in the full script, preserving word occurrences and sentence speed.",
    )


class SpeechRequest(Contract):
    text: Script | None = None
    voice_id: VoiceId | None = None
    settings: Settings | None = None
    mode: Mode | None = None
    title: Title = ""
    project: Title = ""
    replay_take_id: str | None = Field(default=None, pattern=r"^take_[0-9a-f]{32}$")

    @model_validator(mode="after")
    def check_source(self) -> Self:
        if self.replay_take_id:
            if any(x is not None for x in (self.text, self.voice_id, self.settings, self.mode)):
                raise ValueError(
                    "Replay uses the frozen recipe. Give only replay_take_id, title and project."
                )
        elif not self.text:
            raise ValueError("Enter speech text or a replay_take_id.")
        return self


class Resolved(Contract):
    """Frozen before a request enters the queue. No later voice lookup is needed."""

    text: Script
    voice_id: str
    voice_name: str
    version: int | None
    settings: Settings
    mode: Mode
    title: Title
    project: Title
