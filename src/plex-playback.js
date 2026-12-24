export async function requestPlexPlayback(id, csrfToken) {
  const response = await fetch('/api/library/play', {
    method: 'POST',
    // Chromium 68 sends an opaque Origin for the default no-referrer policy.
    mode: 'same-origin',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ id }),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload.error || 'Plex could not start playback.')
  }
}
