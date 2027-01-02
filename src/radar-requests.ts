import type { ApiError, RadarFeedResponse, RadarLibraryMatchesResponse } from '../shared/api.ts'

async function fetchFeed(query: string, signal: AbortSignal): Promise<Partial<RadarFeedResponse>> {
  const suffix = query ? `?${new URLSearchParams({ q: query })}` : ''
  const response = await fetch(`/api/feed${suffix}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  const payload = await response.json().catch(() => ({})) as Partial<RadarFeedResponse & ApiError>
  if (!response.ok) throw new Error(payload.error || 'Reel Radar could not load the feed.')
  return payload
}

async function fetchLibraryMatches(query: string, signal: AbortSignal): Promise<RadarLibraryMatchesResponse | null> {
  try {
    const response = await fetch(`/api/radar/library-matches?${new URLSearchParams({ q: query })}`, { signal })
    return response.ok ? await response.json() as RadarLibraryMatchesResponse : null
  } catch {
    return null
  }
}

export function createRadarRequests() {
  let feedRequest: AbortController | undefined
  let libraryRequest: AbortController | undefined

  function cancelLibraryCheck() {
    libraryRequest?.abort()
    libraryRequest = undefined
  }

  return {
    get feedStarted() {
      return Boolean(feedRequest)
    },
    loadFeed(query: string) {
      feedRequest?.abort()
      feedRequest = new AbortController()
      const { signal } = feedRequest
      return { signal, result: fetchFeed(query, signal) }
    },
    checkLibrary(query: string) {
      cancelLibraryCheck()
      libraryRequest = new AbortController()
      const { signal } = libraryRequest
      return { signal, result: fetchLibraryMatches(query, signal) }
    },
    cancelLibraryCheck,
    cancelAll() {
      feedRequest?.abort()
      cancelLibraryCheck()
    },
  }
}
