import type { ApiError, LibraryPlaybackResponse } from '../shared/api.ts'

export async function requestPlexPlayback(id: string, csrfToken: string, tvId?: string): Promise<LibraryPlaybackResponse> {
  const response = await fetch('/api/library/play', {
    method: 'POST',
    // Chromium 68 sends an opaque Origin for the default no-referrer policy.
    mode: 'same-origin',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ id, tvId }),
  })
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok) {
    const { error } = (payload ?? {}) as Partial<ApiError>
    throw new Error(error || 'Plex could not start playback.')
  }
  return payload as LibraryPlaybackResponse
}
