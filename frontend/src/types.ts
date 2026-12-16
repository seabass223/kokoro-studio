export interface BaseVoice {
  id: string
  name: string
  language: string
  cached: boolean
}
export type Mode = 'text' | 'phonemes'
export type PauseCue = { after: string; ms: number; occurrence: number; anchor_ms?: number | null }
export interface Settings {
  blend: Record<string, number>
  language: string
  speed: number
  sentence_speeds: (number | null)[]
  style_row: number | null
  pronunciations: Record<string, string>
  pauses: PauseCue[]
  gap_ms: number
  lead_ms: number
  tail_ms: number
  pause_clock: 'output' | 'source'
  anchor_source_sha256: string | null
  anchor_end_sample: number | null
  output_hz: 24000 | 48000
  room_seed: number
  varispeed: number
  highpass_hz: number
  deess: number
  room: number
  gain_db: number
  normalize: boolean
}
export type VoiceSummary = { voice_id: string; name: string; version: number | null; mode: Mode }
export type Voice = VoiceSummary & {
  sample_text: string | null
  settings: Settings
  created_at: string | null
  builtin: boolean
}
export interface Catalog {
  voices: VoiceSummary[]
  base_voices: BaseVoice[]
  languages: Record<string, string>
}
export interface StudioInfo extends Catalog {
  voices: Voice[]
  cached: boolean
  version: string
  mcp_url: string
  mcp_ui: boolean
  library: string
  stdio: { command: string; args: string[] }
}
export interface Draft {
  text: string
  mode: Mode
  voice_id: string
  settings: Settings
  title: string
  project: string
}
export interface Plan {
  words?: { text: string; phone_count: number }[]
  chunks: {
    sentence: number
    text: string
    phonemes: string
    speed: number
    pauses: { after: string; ms: number; position: number }[]
  }[]
  warnings: string[]
}
export type Preview = { phoneme_script: string; request: Draft; plan: Plan; ratios: Record<string, number> }
export interface Take {
  id: string
  title: string
  text: string
  project: string
  voice_id: string
  voice_name: string
  source: string
  version: number | null
  created_at: string
  seconds: number
  sha256: string
  path: string
  recipe_path: string
  alignment_path?: string
  alignment_sha256?: string
  alignment_size?: number
  sample_rate: number
  channels: number
  dry_path?: string
  dry_sha256?: string
  dry_seconds?: number
  warnings: string[]
}
export interface Recipe {
  request: Draft & { voice_name: string; version: number | null }
  plan: Plan
  render: {
    audio: {
      peak_dbfs: number
      gain_reduction_db: number
      peaks: number[]
      dry_peaks?: number[] | null
      pitch_change_semitones: number
    }
    ratios: Record<string, number>
    wav_sha256: string
    file_hashes: Record<string, string>
  }
}
export interface JobStatus {
  jobId: string
  state: 'working' | 'completed' | 'failed' | 'cancelled'
  phase: string
  message: string
  progress: number
  pollIntervalMs: number
  data: { title: string; voice_id: string; voice_name: string; source: string; project: string }
  error?: { code: string; message: string }
}
export type SessionState = { loaded: boolean; jobs: JobStatus[]; latest: string | null }

export function refId(voice: VoiceSummary) {
  return voice.voice_id + (voice.version ? '@' + voice.version : '')
}
export function voiceDraft(voice: Voice, prev?: Draft): Draft {
  return {
    voice_id: refId(voice),
    text: prev?.text ?? voice.sample_text ?? '',
    mode: voice.mode,
    settings: voice.settings,
    title: prev?.title ?? '',
    project: prev?.project ?? '',
  }
}
export function fromRecipe(recipe: Recipe): Draft {
  const r = recipe.request
  const id = r.voice_id === 'blend' && !r.version ? '' : r.voice_id + (r.version ? '@' + r.version : '')
  return {
    text: r.text,
    mode: r.mode,
    voice_id: id,
    settings: r.settings,
    title: r.title,
    project: r.project,
  }
}
export function asRequest(draft: Draft) {
  return { ...draft, voice_id: draft.voice_id || undefined }
}
export function clock(seconds: number) {
  if (!Number.isFinite(seconds)) return '0:00'
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}
export function percent(x: number) {
  return Math.round(x * 1000) / 10 + '%'
}
export function slug(s: string) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|-+$/g, '')
    .slice(0, 64)
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
export type Edit = (changes: Partial<Settings>) => void
