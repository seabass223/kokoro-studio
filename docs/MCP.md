# Kokoro Studio MCP

Use one transport. Both talk to the same local engine as the desktop. No account or API key is needed.

- **Streamable HTTP** connects to `http://127.0.0.1:7863/mcp`. Launch the studio first, or run `python -X utf8 studio.py serve` for a persistent listener. The server binds only to loopback.
- **stdio** runs the [sample client configuration](../examples/mcp-client.json). The command starts the background service on demand and leaves standard output to MCP. The **MCP** button in Studio copies the resolved Python path and current port. Replace the example paths with your own. The sample uses the machine's `python` on PATH and the default port.

```json
{
  "mcpServers": {
    "kokoro": {
      "command": "python",
      "args": ["-X", "utf8", "C:\\path\\to\\kokoro-studio\\studio.py", "stdio"]
    }
  }
}
```

A client using TOML server entries can use the same command and arguments.

```toml
[mcp_servers.kokoro]
command = "python"
args = ["-X", "utf8", "C:/path/to/kokoro-studio/studio.py", "stdio"]
```

## Example session

**1. Choose a voice.** Call `list_voices({})` to see saved IDs, the nine language codes and cache availability. `get_voice({"voice_id":"reader@1"})` returns the full revision. Supply `voice_id` to reuse its settings for new text.

**2. Preview the reading.** Give `preview_speech` the following arguments. It returns the resolved request, normalized ratios, phonemes, pause positions, speeds, warnings and a ready-to-edit `phoneme_script`. Preview never runs the neural network.

```json
{
  "voice_id": "reader@1",
  "text": "Look up at the stars. Can you find the moon?",
  "settings": { "lead_ms": 200 }
}
```

**3. Start and retrieve the files.** Give `generate_speech` the same arguments. The [demo example](../examples/demo.json) also supplies a title and project. The result is a handle with `jobId`, `statusTool`, `resultTool`, `cancelTool` and `pollIntervalMs`. The job ID becomes the saved take ID.

- Call `job_status` with `{"jobId":"<returned id>","waitMs":25000}` until the state is terminal. Respect `pollIntervalMs` between polls. A change of phase may end the wait early. `waitMs` is optional and ranges from 0 to 30000.
- On `completed`, call `job_result` with `{"jobId":"<returned id>"}`. Read `structuredContent.data.take.path` for the primary local file and `dry_path` for the optional dry stem. Use `structuredContent.artifacts` for MCP resource URIs, MIME types, SHA-256, size, suggested names and loopback URLs. The primary WAV can also be requested with `inline:true` up to 10 MB.
- For an MCP resource, call `resources/read` on the same server. Decode a WAV from `blob` or encode a JSON file's `text` as UTF-8. Verify the byte length and SHA-256 against the artifact. Keep the final newline on JSON text.
- For `failed` or `cancelled`, read `message`. Use `job_cancel` with the same `jobId` to request cancellation. A running render stops at the next safe step. A job that has already finished keeps its status.

**4. Give that exact treatment a reusable ID.** Call `save_voice` with the following arguments after substituting the completed take ID. This copies the resolved blend, processing, timing, mode and sample. It includes any scene-specific lead and tail settings on that take.

```json
{"voice_id":"sky-guide","name":"Sky guide","from_take_id":"<returned id>"}
```

To save a fresh blend without rendering first, call `save_voice` with complete settings. See the [starter voice](../examples/reader.json) for a complete example.

**5. Reuse or replay.** A new script can use `generate_speech({"voice_id":"sky-guide@1","text":"The sun is rising."})`. An exact repeat uses `generate_speech({"replay_take_id":"<returned id>"})`, optionally with a new `title` or `project`. The saved plan remains pinned even after voice revisions. The job fails if any WAV or previously saved alignment differs from its recorded checksum.

## Direct a performance

Call `pitch_guide({})` for presets and example deliveries. Decide what the speaker intends and which word carries it. A curious “Really?” and a skeptical “Really?” can use the same spelling. Try a rising finish for the first and a small dip followed by a rise for the second. Pitch is one cue to emotion. The voice, phrasing, timing and surrounding words also matter.

| Intent | Preset | Starting strength | Direction |
| --- | --- | --- | --- |
| Curiosity | `question` | 0.8–1 | Lift the last meaningful word of a yes/no question. |
| Confidence or closure | `fall` | 0.6–0.9 | Settle on the final word of the answer. |
| Contrast | `emphasis` | 0.5–0.8 | Peak on the word that corrects an assumption, then return. |
| Warmth or sympathy | `soften` | 0.4–0.6 | Ease down on one reassuring word. Try slowing that sentence slightly. |
| Delight | `excited` | 0.6–0.8 | Lift the key word early and finish a little higher. |
| Doubt or hesitation | `uncertain` | 0.5–0.8 | Dip then rise. A short pause before the key word can help. |

**Try the same line two ways.** Pass this object to `preview_speech`. Check the resolved `plan.warnings` and `pitch_targets`. Each target gives the exact word, occurrence, sounds and pass.

```json
{
  "voice_id": "reader@1",
  "text": "Can you find the moon?",
  "settings": {
    "pitch": [{"word": "moon", "preset": "question", "strength": 1}]
  }
}
```

1. Call `audition_speech` with the same object. Compare with `"pitch": []` for the original delivery. Both calls return an inline WAV in memory. They create no job, take, file or delivery event. Playback is up to the host.
2. For a multi-sentence script, keep the full text and add `pass_index` to `audition_speech` or `pitch_guide`. It selects one chunk, starting at 1. For the two-sentence demo, use 2 for “Can you find the moon?”. This preserves occurrence counts, inline pronunciations, line speed and pauses. Leading and trailing padding are omitted. A preview allows up to ten seconds of pauses.
3. Send the chosen object to `generate_speech` without `pass_index`. The recipe records both the requested cues and their resolved curves. Use `replay_take_id` for the verified performance.

**Fine control.** Each cue applies to one occurrence of a word. Text labels ignore case. Phoneme labels match the raw group exactly, including stress and case, without surrounding punctuation. `occurrence` starts at 1 across the full script. Supply one cue per occurrence, up to 256 cues. Missing targets produce warnings. A supplied list replaces inherited voice cues.

- Use either `preset` or `points`. The latter takes 2–9 evenly spaced targets from −6 to +6 semitones relative to the starting pitch. `[0,0,1,3,5]` gives a rising finish. `[0,0]` aims for a level pitch. Use an empty cue list to restore natural intonation.
- `strength` blends the natural pitch at 0 with the full target at 1. The engine smooths voiced joins and limits changes to nine semitones per frame. Unvoiced sounds and silence retain their original values. The duration prediction stays intact.
- Use `phone_start` for a single sound or add an inclusive `phone_end` to extend it. Count from 1 in the target's `phones` list. Stress and length marks stay with their sound. This example focuses on the “oo” and final “n”.

```json
{
  "voice_id": "reader@1",
  "mode": "phonemes",
  "text": "kæn ju fˈInd ðə mˈun?",
  "settings": {
    "pitch": [{"word": "mˈun", "phone_start": 2, "phone_end": 3, "points": [0,-1,0,2,4]}]
  }
}
```

With a script, `pitch_guide` runs the predictor without saving audio. Check `structuredContent.trace.edits` for a few before-and-after measurements per cue or a note about insufficient voicing. The full `natural_hz` and `edited_hz` arrays give model pitches before varispeed, room and other effects. `edges` maps zero-based symbol offsets to frames, each 12.5 ms. For a target, slice from `edges[offsets[0]]` up to but excluding `edges[offsets[-1]]`. Values below `voiced_hz` indicate unreliable or unvoiced frames. Use the finished WAV's alignment for animation.

When moving from text to phonemes, use the `phoneme_script` and `phoneme_pitch` returned by `preview_speech`. Set `mode` to `phonemes` and replace `settings.pitch` with `phoneme_pitch` to carry over matching edits. Check the plan again after rewriting a word. A joined or expanded pronunciation can change the word boundaries.

## Lip sync

Studio 1.1 and later return `"alignment": true` in both `list_voices` structured content and `GET /api/health`. No extra render option is needed. Use plain English text and a pinned text voice such as `reader@1` for FaceCue.

1. Wait for the job to reach `completed`. From `job_result` or `get_take`, select the auxiliary artifact whose URI ends in `/alignment.json`. The recipe also has MIME type `application/json`.
2. Read `kokoro://takes/{jobId}/alignment.json` via MCP, fetch `GET /api/takes/{jobId}/alignment.json` over loopback or use `data.take.alignment_path` locally. Replace `{jobId}` with the returned take ID. The WAV and recipe use the same directory.
3. Check the original UTF-8 bytes against `recipe.render.file_hashes["alignment.json"]` before parsing. Verify `audio.wav` from that same take. The result also includes `alignment_size` and `alignment_sha256` in `data.take`.

For example, the spoken word “Go!” can have these timings.

```json
{
  "alphabet": "kokoro",
  "words": [
    {
      "text": "Go",
      "phones": [
        { "symbol": "ɡ", "stress": 0, "start": 0.12, "end": 0.18 },
        { "symbol": "O", "stress": 1, "start": 0.18, "end": 0.43 }
      ]
    }
  ]
}
```

Each interval runs from `start` inclusive to `end` exclusive in seconds from frame zero of **audio.wav**. A word starts at its first phone and ends at its last. Stress is 0 for unstressed, 1 for primary and 2 for secondary. Stress markers contribute their time to the next sound. Silence and punctuation leave gaps. Lead-in, trimming, sentence gaps, inserted pauses, resampling and varispeed are already accounted for. The dry stem uses the same timeline. Tail padding and room decay add no poses.

The timing estimates come from Kokoro's duration predictor during synthesis. The plan keeps word order through pronunciation overrides and long lines. Joined readings or expanded numbers can require an inferred word boundary. In raw phoneme mode word labels are the phoneme groups themselves. FaceCue expects a matching transcript and its supported English sounds. For phrase overrides, separate each word's sounds with a space.

For FaceCue, keep a line within 4,096 characters and 2,000 words, with at most 256 characters and 256 phones per word. The final WAV must be between 50 milliseconds and 10 minutes. These are FaceCue import limits. Studio can also export timing for longer scripts and other languages.

Older takes omit this resource and return HTTP 404 for it. Replay with `replay_take_id` to create a new take with timing while preserving and verifying the original audio.

### Try it with FaceCue

With Studio running on the default port and the FaceCue CLI available, run these commands from the Studio repo. The [sample scene](../examples/facecue.json) uses the starter voice `reader@1` and adds gestures anchored to the demo dialogue.

```powershell
facecue voices --port 7863
facecue build examples/facecue.json --kokoro-studio 7863 --out outputs/facecue --preview
facecue verify outputs/facecue
```

Open `outputs/facecue/preview.html` and select “I'd” to check the nod after the last pause. To use another saved voice, replace `studioVoice` with the exact ID and revision from `facecue voices`.

## Tools and persistence

| Tool | Arguments and behavior |
| --- | --- |
| `list_voices` | No arguments. Returns the latest saved revisions, base presets, cached flags, language names and `alignment` support. |
| `get_voice` | `voice_id` accepts a base preset, a saved ID or a pinned ID such as `reader@1`. |
| `save_voice` | Supply `voice_id` and either `settings` or `from_take_id`. Optional `name` and `expected_version`. When saving settings directly, optional `mode` and `sample_text` are also accepted. A new ID omits `expected_version`. Revisions require the current version and complete settings. |
| `preview_speech` | `text`, optional `mode`, `voice_id`, `settings`. Returns the plan, `pitch_targets`, `pitch_presets`, `phoneme_script` and `phoneme_pitch`. |
| `pitch_guide` | No arguments for direction, presets and examples. Supply `text` and optional `voice_id`, `mode`, `settings`, `pass_index` to inspect a pitch curve. |
| `audition_speech` | Same input as `preview_speech`, plus optional `pass_index` (default 1). Returns one pass as an inline WAV without saving. |
| `audition_phonemes` | App-only listening control. Takes `text`, the form's current `settings` and optional `mode` (default `phonemes`). Runs a short excerpt on the shared CPU worker and returns inline WAV audio. No job ID, take, resource or delivery notification is created. |
| `generate_speech` | Same render inputs plus optional `title` and `project`. Alternatively, supply `replay_take_id`. The default headless base voice is `af_heart`. |
| `job_status` | `jobId`, optional `waitMs`. Progress ranges from 0 to 1. |
| `job_cancel` | `jobId`. Cancels pending work immediately and active work cooperatively. |
| `job_result` | `jobId`, optional `inline`. Includes the primary WAV, optional mono stem, alignment and replay recipe. |
| `list_takes` | Optional `query`, `limit` from 1 to 100 and `offset`. Searches voice, project, title and text. Newest first. |
| `get_take` | `take_id`. Returns the saved result and resource links after restarts and job expiry. |

Job handles are retained for an hour after completion. The library retains saved voices and completed takes independently. A single FIFO worker handles one active render and up to 24 waiting jobs. If the queue is full, respect the `busy` error and `retryAfterMs`. Early result requests return `not_ready`. Other errors include `invalid_input`, `not_found`, `unavailable`, `failed` and `cancelled`.

## Settings

When generating or previewing, omitted fields inherit from the chosen revision. Supplying a map or array replaces the whole field. For example, `{"pauses":[]}` clears word cues. Setting `speed` alone resets inherited sentence speeds to match the UI's **All lines** control. Supply `sentence_speeds` in the same patch to retain per-sentence values. Saving a new revision uses full settings and fills omissions with base defaults.

| Key | Meaning |
| --- | --- |
| `blend` | 1–54 base preset IDs with nonnegative relative weights. At least one must be positive. |
| `language` | `en-us`, `en-gb`, `es`, `fr-fr`, `hi`, `it`, `pt-br`, `ja` or `zh`. Use raw phonemes for the last two. |
| `speed`, `sentence_speeds` | Multipliers 0.5–2.0. A null or absent list element uses `speed`. Indices follow sentences or raw lines. |
| `style_row` | Null selects a row by symbol count. An integer from 1 to 510 fixes the style for all passes. |
| `pitch` | Word cues with `word`, either `preset` or `points`, and optional `occurrence`, `strength`, `phone_start`, `phone_end`. See [Direct a performance](#direct-a-performance). |
| `pronunciations` | Dictionary of words or phrases to Kokoro symbols. Inline `[word](/wˈɜɹd/)` wins. Use `ˈ` and `ˌ` for stress. |
| `pauses` | List of objects with `after`, `ms` from 1 to 10000, optional `occurrence` starting at 1. Inline `[180ms]` is a single-use break. Raw mode ignores word cues and dictionary entries. |
| `gap_ms`, `lead_ms`, `tail_ms` | Each 0–10000. The default gap is 120 ms. Lead and tail default to 0. |
| `pause_clock` | `output` for finished milliseconds or `source` before resampling. Lead and tail always use output time. |
| `anchor_source_sha256`, `anchor_end_sample` | Advanced timing from a known source print. The optional endpoint is exclusive at 24 kHz. Per-cue `anchor_ms` or inline `[180ms@600ms]` requires a source hash. Measured points only apply when the source matches. |
| `varispeed` | 0.5–2.0. Multiplies pitch and playback rate together after synthesis. |
| `highpass_hz`, `deess` | Low cut 0–350 Hz, de-ess depth 0–1. Zero disables either effect. |
| `room`, `room_seed` | Depth 0–1 and integer seed 0–2147483647. A positive depth creates a stereo primary and a clean mono stem. |
| `normalize`, `gain_db` | Boolean peak normalization and −36 to +12 dB mix gain with peak protection. |
| `output_hz` | 24000 or 48000 Hz, 16-bit PCM WAV. |

## Embedded UI and job discovery

The server uses the [MCP Apps extension](https://modelcontextprotocol.io/extensions/apps/overview) for the tool-associated HTML resource `ui://kokoro/speech.html`. It also implements YuE2 Studio's **MCP Micro-UI Jobs** draft `dev.micro-ui/jobs` version `0.1.0`. These are separate layers. A text-only MCP client can complete the entire workflow without either view or notifications.

- Discover the start tool and companion names in `tools/list` under `_meta["dev.micro-ui/jobs"]`. Discover the view under `_meta.ui.resourceUri`. Hosts read the view with `resources/read` and MIME type `text/html;profile=mcp-app`.
- A client that negotiated Apps support may call `generate_speech` without text. It receives `input_required` with the draft, and the view collects input. Other clients should pass the script directly.
- A host consuming the profile's view notifications advertises `hostCapabilities.experimental["dev.micro-ui/jobs"]` with `{"version":"0.1.0"}`. The view emits `started`, `status` and `completed` under `micro-ui-jobs/notifications/`. It accepts `delivered` from the host.
- Track the job independently. Closing or remounting a view does not cancel a job. The player starts paused. The view loads resources through its host and makes no direct network requests.

## Minimal Python client

With the service running, execute this from the repo root in the installed environment. It checks every delivered file without writing a duplicate.

```python
import base64
import hashlib
import json
from pathlib import Path

import anyio
from mcp import Client


async def main():
    args = json.loads(Path("examples/demo.json").read_text("utf-8"))
    async with Client("http://127.0.0.1:7863/mcp") as client:
        async def call(name, params):
            reply = await client.call_tool(name, params)
            if reply.is_error:
                raise RuntimeError(reply.content)
            return reply.structured_content

        handle = await call("generate_speech", args)
        job = {"jobId": handle["jobId"]}
        while True:
            status = await call(handle["statusTool"], {**job, "waitMs": 25000})
            if status["state"] != "working":
                break
            await anyio.sleep(status["pollIntervalMs"] / 1000)
        if status["state"] != "completed":
            raise RuntimeError(status["message"])
        result = await call(handle["resultTool"], job)
        documents = {}
        for file in result["artifacts"]:
            item = (await client.read_resource(file["uri"])).contents[0]
            data = item.text.encode("utf-8") if hasattr(item, "text") else base64.b64decode(item.blob)
            assert len(data) == file["size"]
            assert hashlib.sha256(data).hexdigest() == file["sha256"]
            if file["mimeType"] == "application/json":
                documents[file["uri"].rsplit("/", 1)[-1]] = data
        raw = documents["alignment.json"]
        hashes = json.loads(documents["recipe.json"])["render"]["file_hashes"]
        assert hashlib.sha256(raw).hexdigest() == hashes["alignment.json"]
        for word in json.loads(raw)["words"]:
            print(word["text"], word["phones"][0]["start"], word["phones"][-1]["end"])
        print(result["data"]["take"]["path"])


anyio.run(main)
```
