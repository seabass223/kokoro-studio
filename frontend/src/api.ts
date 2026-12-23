import type {
  Draft,
  Excerpt,
  JobStatus,
  PitchTrace,
  Preview,
  Recipe,
  SessionState,
  StudioInfo,
  Take,
  Voice,
} from './types'
import { asRequest } from './types'

async function response(path: string, body?: unknown, signal?: AbortSignal) {
  const res = await fetch('/api/' + path, {
    signal,
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
  if (!res.ok) {
    if (path === 'audition' && [404, 405].includes(res.status)) {
      throw new Error('Restart the Studio server to enable audio previews.')
    }
    const err = await res.json().catch(() => null)
    throw new Error(err?.detail ?? 'Studio request failed (' + res.status + ')')
  }
  return res
}
async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await response(path, body, signal)).json()
}
export const api = {
  info: () => request<StudioInfo>('studio'),
  state: () => request<SessionState>('state'),
  voice: (id: string) => request<Voice>('voices/' + encodeURIComponent(id)),
  save: (body: unknown) => request<Voice>('voices', body),
  preview: (draft: Draft, signal?: AbortSignal) => request<Preview>('preview', asRequest(draft), signal),
  audition: async (clip: Excerpt, signal: AbortSignal) =>
    (await response('audition', clip, signal)).arrayBuffer(),
  analyzePitch: (clip: Excerpt, signal: AbortSignal) => request<PitchTrace>('pitch', clip, signal),
  generate: (draft: Draft) => request<{ jobId: string }>('jobs', asRequest(draft)),
  replay: (id: string) => request<{ jobId: string }>('jobs', { replay_take_id: id }),
  job: (id: string) => request<JobStatus>('jobs/' + id),
  cancel: (id: string) => request<JobStatus>('jobs/' + id + '/cancel', {}),
  takes: (query = '', offset = 0) =>
    request<Take[]>(`takes?limit=30&offset=${offset}&query=${encodeURIComponent(query)}`),
  take: (id: string) => request<Take>('takes/' + id),
  recipe: (id: string) => request<Recipe>('takes/' + id + '/recipe.json'),
}
export const file = (id: string, suffix = 'audio.wav') => '/api/takes/' + id + '/' + suffix
