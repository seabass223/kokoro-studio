# Kokoro Studio

Turn a script into a WAV file and a phoneme timeline for lip sync. Kokoro Studio runs [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) on your Windows CPU. The desktop editor and [MCP server](docs/MCP.md) share a render queue, saved voices and take library.

![Kokoro Studio editing a two-sentence stargazing script with three blended voices and separate sentence speeds](docs/reader.png)

## Make your first take

1. After [installation](#install-on-windows), open **Kokoro Studio.exe** or **Kokoro Studio.cmd**. The editor starts with the [Reader voice](examples/reader.json).
2. Press **Ctrl+Enter** to generate the sample. Press **Play** to listen. Switch between **Mix** and **Dry** to hear what the room effect adds.
3. Select a word and choose **Pronounce** or **Add pause**. Use **Preview phonemes** to check the reading before generating another take.
4. Choose **WAV** to download the selected version. Click the take name to download **Alignment** for animation or **Recipe** for reproducible rendering.

Press **Ctrl+S** to save a blend. Use `reader` for the latest revision or `reader@1` to keep the original delivery. **Library** lets you search takes by project, title, voice or text and load one back into the editor.

## Write and hear phonemes

1. Select a word in **Text** and choose **Pronounce**. **From spelling** fills in the default reading for the current language. For a whole script, open **Preview phonemes**, choose **Edit as phonemes**, then open **Sound keyboard**.
2. Find a sound by its spelling or example word. Try `sh` or `ship`. The colored letters show which part of the word matches the symbol. The speaker plays the example in your current voice. Choose the symbol to insert it at the cursor or replace the highlighted characters.
3. For example, enter `ʃˈɪp` for “ship”. Highlight `ʃ` and choose **Play selection**. Replace it with `ʧ` and listen to the whole word to hear “chip”. **Alt+Enter** plays the selection in the editor, or the current phoneme line when nothing is selected.
4. Choose **Apply pronunciation** to update the voice's dictionary or **Done** to keep the edited phoneme script. **Cancel** discards edits in the dialog.

You can also highlight plain text in the script or select sounds in **Preview phonemes**. An isolated consonant can be very short. Use its speaker button to hear it in a word. Select a stress or tone mark by itself to hear an example of its effect. The [Misaki English sound guide](https://github.com/hexgrad/misaki/blob/main/EN_PHONES.md) gives more examples of Kokoro's notation.

Listening runs Kokoro locally in memory using the live blend, speed and mix. It leaves the selected take and library unchanged. Previews skip lead and tail silence and saved word pauses. Inline pauses in the excerpt are kept. Select up to 510 symbols across eight lines with up to ten seconds of requested silence. **Generate** still renders and saves a take.

## Shape a question or an emotion

![Reader's pitch editor with Question applied to moon. The dashed natural pitch falls as the purple target rises.](docs/pitch.png)

1. In Reader, highlight **moon** in “Can you find the moon?” and choose **Pitch** under the script. In raw mode, use `kæn ju fˈInd ðə mˈun?` and select `mˈun`. You can also pick a word or a few sounds in **Preview phonemes**.
2. Choose **Question**. The dashed curve shows the model's natural pitch. The purple points set a target in semitones relative to the starting pitch. Drag a point vertically or use the arrow keys in 0.1-semitone steps. Hold Shift for whole semitones.
3. Compare **Play original** and **Play edit**. These use the full model pass and its sentence speed, pronunciation and pauses. **Alt+Enter** plays the edit. Lower **Strength** for a subtler effect. Listening creates no take or file.
4. Choose **Apply pitch**. Studio [underlines the edited word or phonemes in Script](docs/script-pitch.png) and places the cursor there. **Play line** follows the cursor. The play button beside **moon** always replays its edited line, even if you move the cursor. Click the curve to adjust it.
5. **Reset word** restores one word. **Reset all** removes all the curves once applied. **Generate** saves the take with its exact curves. Saving a voice also saves the word cues.

Choose the vowel button to bend just the “oo”, or Shift-click a second sound to extend the selection. Each occurrence gets one curve. A green dot marks edited words. Pitch affects voiced sounds. A hiss, a pause or a very short sound may have too few pitched frames to change. For an agent workflow, see [Direct a performance over MCP](docs/MCP.md#direct-a-performance).

## Install on Windows

**The bundled installer requires a specific storage setup.** It expects Windows 11, PowerShell 7, 64-bit Python 3.12, uv, Node.js 24, the .NET Framework C# compiler and Edge or Chrome. It also requires an external `devstore` command, which is not bundled here. The installer checks that `HF_HOME`, `UV_CACHE_DIR` and `npm_config_cache` use drive A and that an existing `.venv` is a directory junction to that drive. The model downloader also checks the cache drive.

```powershell
git clone https://github.com/seabass223/kokoro-studio.git
Set-Location kokoro-studio
.\Install.cmd -CheckOnly
.\Install.cmd
```

Setup builds the desktop and embedded interfaces, prepares the [pinned ONNX model](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) and downloads five starter voices. Cached voices work offline. Use `.\Install.cmd -AllVoices -Dev` for all 54 presets and development dependencies.

Run `python -X utf8 studio.py check` to diagnose the installation without downloading models. If startup fails, check `logs/studio.log`. If eSpeak NG is unavailable, you can still use raw phonemes and replay existing takes.

## Automate speech and lip sync

Launch Studio and connect an MCP client to `http://127.0.0.1:7863/mcp`, or use the **MCP** button to copy a stdio configuration. Only connect clients you trust with your library. They can retrieve scripts, local paths and generated audio.

Pass this request to `preview_speech` to inspect the pronunciation or `generate_speech` to render it.

```json
{
  "voice_id": "reader@1",
  "text": "Look up at the stars. Can you find the moon?"
}
```

Poll `job_status` with the returned `jobId`, then call `job_result` when the job completes. Each word in `alignment.json` includes estimated phoneme times in seconds from the start of the finished WAV. See the [MCP walkthrough](docs/MCP.md#example-session), [timing format](docs/MCP.md#lip-sync) and [FaceCue example](examples/facecue.json).

## How the controls work

| Control | Effect |
| --- | --- |
| Voice blend | Relative weights are normalized over positive entries. Any number of the 54 distinct presets can contribute. The numbers in the right column are the effective percentages. |
| All lines | Changes the Kokoro speech speed from 50% to 200% and clears sentence overrides. Edit a numbered row for a separate speed. |
| Pitch | Shapes a word or a range of sounds before audio synthesis. The six presets are Question, Fall, Emphasis, Soften, Excited and Uncertain. |
| Line gap and pauses | Gap adds silence between sentences. A word cue targets one occurrence, counted from 1 in the whole script. A missing word produces a note. Inline `wait[180ms]` overrides a saved pause at the same boundary. Punctuation can already supply a natural pause. |
| Pronunciation | A dictionary applies to matching words and phrases. Longer phrases take priority. Inline `[go](/ɡˈO/)` or `[to](/tə/)` wins over the dictionary. Case and curly apostrophes are normalized. |
| Phonemes | Use Kokoro v1 symbols directly, one sentence per line. `ˈ` marks primary stress and `ˌ` marks secondary stress. `I` represents the vowel in “my”, `O` the vowel in American “go” and `ɡ` the hard g. **Edit as phonemes** transfers the preview with the original sentence breaks and pause timings. |
| More settings | Set the language, pause clock, lead and tail silence, fixed style row, WAV sample rate and room seed. Lead and tail are always measured on the output clock. |
| Varispeed | Resamples the finished delivery. Lower settings reduce pitch and lengthen the take. The separate model speed changes how Kokoro performs the line. |
| Low cut and de-ess | A high-pass filter attenuates rumble. A dynamic high-band detector reduces sibilance. Both are off at zero. |
| Room | Adds repeatable stereo reflections from a seed and preserves a separate dry mono file. The dry file includes timing, filtering, de-essing, varispeed and optional normalization. Final mix gain only applies to the primary output. |
| Normalize and gain | Normalize targets about −0.63 dBFS before output gain. Peak protection reduces excess gain. Take information reports the reduction. |

Drag a dial vertically, hold Shift for finer motion, double-click to reset, use arrow keys or type the exact number. Text phonemization uses eSpeak NG for American and British English, Spanish, French, Hindi, Italian and Brazilian Portuguese. For Japanese and Mandarin, supply Kokoro phonemes. eSpeak supplies text pronunciation only. Kokoro generates the sound.

## Reproducibility and storage

Each base preset contains 510 rows of 256 float32 values. For each pass the engine selects the row corresponding to the phoneme count or a fixed 1-based row. It combines those vectors in descending weight order with a stable ID tie-break. An unedited pass runs the quantized ONNX CPU graph once. A pitch edit first reads the predicted fundamental frequency (F0) and token durations, then scales voiced frames before decoding the audio. The changes are made in memory. The cached model stays untouched.

The native audio is 24 kHz. WAV output is 16-bit PCM at 24 or 48 kHz. The script limit is 6,000 characters and 256 passes. The compiler splits long lines at word boundaries under the 510-symbol model limit. The service limits requested cue and line-gap silence to two minutes and native speech plus line gaps to ten minutes.

By default `outputs/studio.sqlite3` holds the voice revisions and take index. Each new `outputs/takes/<take_id>/` contains `audio.wav`, `alignment.json`, `recipe.json` and, with room enabled, `dry.wav`. Use **Mix** and **Dry** in the player to audition the versions and download the selected WAV. Both versions use the same speech timing. Click the take name to copy paths or download files. Back up the entire library together. Set `KOKORO_LIBRARY` before starting the service to choose a different output folder. This setting only affects user-created takes and saved voices.

For takes saved before version 1.1, use **Render & verify** to create a new take with timing. Studio verifies the original audio checksums and leaves the old take intact.

Recipes freeze the selected ID and revision, full settings, exact phonemes, style rows and hashes, timing, model revisions, runtime versions, levels and file checksums. Verified replay bypasses text conversion and uses the frozen plan. A mismatch fails the job before a new take is published. Keep the original WAVs for archival use, since numerical behavior can differ across processors and runtime versions.

## Runtime and development

Desktop and stdio share one local queue. Closing a view keeps in-flight jobs running. An automatically started server exits after ten idle minutes. An open studio, active requests or a connected stdio client keep it alive. `KOKORO_IDLE_SECONDS` changes the auto-start timeout, and zero disables it. `KOKORO_PORT` defaults to `7863`. For a continuously available HTTP listener, run `serve` in a terminal. Use Ctrl+C to stop it. Background startup logs are in `logs/studio.log`.

```powershell
python -X utf8 studio.py serve
# In another terminal, after installing with -Dev
python -X utf8 studio.py test -q
Set-Location frontend
npm.cmd run build
npm.cmd test
```

The browser tests use Edge and a temporary library. The Python tests skip optional integrations when the corresponding tools or model files are unavailable.

## License

Kokoro Studio is distributed under the [Apache License 2.0](LICENSE). The model, voice banks and dependencies are distributed separately under their respective licenses.
