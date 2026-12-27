import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { config } from './config.ts'
import { normalizeTitle } from './movie-library.ts'
import { tmdbSearchResponseSchema } from './schemas/tmdb.ts'
import type { TmdbSearchResult } from './schemas/tmdb.ts'
import { comparableTitle, parseTitle, sameTitle } from './search-relevance.ts'
import type { ReleaseTitle } from './search-relevance.ts'

const TMDB_TOKEN_FILE = config.tmdbTokenFile
const MAX_POSTER_BYTES = 512 * 1024
const MAX_CACHED_POSTERS = 80
const MAX_ACTIVE_LOOKUPS = 3
const MAX_PENDING_LOOKUPS = 32
const POSTER_TTL = 24 * 60 * 60_000
const MISS_TTL = 30 * 60_000

type PosterIdentity = {
  key: string
  kind: 'movie' | 'tv'
  title: string
  comparableTitle: string
  year: string
}

type Poster = {
  contentType: 'image/jpeg' | 'image/png'
  body: Buffer
}

export async function readTmdbToken() {
  const token = (await readFile(TMDB_TOKEN_FILE, 'utf8').catch(() => '')).trim()
  return /^[A-Za-z0-9._-]+$/.test(token) ? token : ''
}

export function radarPosterIdentity({ title, category = '' }: ReleaseTitle): PosterIdentity | null {
  const kind = /^movie(?:\/|$)/i.test(category) ? 'movie' : /^tv(?:\/|$)/i.test(category) ? 'tv' : null
  if (!kind || /\bpacks?\b/i.test(category) || typeof title !== 'string') return null

  const identity = parseTitle(title, { television: kind === 'tv' })
  const titleKey = identity.title.replace(/ /g, '')
  if (!titleKey || !identity.year || identity.isCollection || /\b(?:collection|trilogy|quadrilogy|duology|double feature)$/i.test(identity.lookupTitle)) return null

  const key = createHash('sha256').update(`${kind}:${titleKey}:${identity.year}`).digest('hex').slice(0, 24)
  return { key, kind, title: identity.lookupTitle, comparableTitle: identity.title, year: identity.year }
}

function findPosterPath(results: readonly TmdbSearchResult[], identity: PosterIdentity) {
  const matches = new Map<number, { path: TmdbSearchResult['poster_path']; votes: number }>()
  for (const result of results) {
    const movie = identity.kind === 'movie'
    const date = movie ? result.release_date : result.first_air_date
    const names = movie ? [result.title, result.original_title] : [result.name, result.original_name]
    if (date?.slice(0, 4) !== identity.year) continue
    if (names.some((name) => name && sameTitle(comparableTitle(normalizeTitle(name)), identity.comparableTitle))) {
      matches.set(result.id, { path: result.poster_path, votes: Number(result.vote_count) || 0 })
    }
  }
  const [first, second] = [...matches.values()].sort((left, right) => right.votes - left.votes)
  if (!first) return null
  // A short film or translated title can share the exact name and year with a widely cataloged feature.
  if (second && (first.votes < 100 || first.votes < 10 * Math.max(second.votes, 1))) return null

  return first.path && /^\/[A-Za-z0-9_-]+\.(?:jpe?g|png)$/i.test(first.path) ? first.path : null
}

async function readBody(response: Response) {
  if (!response.body) throw new Error('TMDB response was empty')
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > MAX_POSTER_BYTES) throw new Error('TMDB response is too large')
    chunks.push(chunk)
  }
  if (!bytes) throw new Error('TMDB response was empty')
  return Buffer.concat(chunks, bytes)
}

export function createRadarPosterLookup({ fetchImpl = fetch, readToken = readTmdbToken, now = Date.now } = {}) {
  const cache = new Map<string, { poster: Poster | null; expiresAt: number }>()
  const pending = new Map<string, Promise<Poster | null>>()
  const queue: (() => Promise<void>)[] = []
  let active = 0
  let retryAfter = 0

  async function request(url: URL, headers?: RequestInit['headers']) {
    if (now() < retryAfter) throw new Error('TMDB is temporarily rate limited')
    const response = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5_000) })
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after')) || 30
      retryAfter = now() + Math.min(300, Math.max(1, seconds)) * 1_000
      await response.body?.cancel()
      throw new Error('TMDB is temporarily rate limited')
    }
    return response
  }

  async function fetchPoster(identity: PosterIdentity): Promise<Poster | null> {
    const token = await readToken()
    if (!token) return null
    const query = new URL(`https://api.themoviedb.org/3/search/${identity.kind}`)
    query.searchParams.set('query', identity.title)
    query.searchParams.set(identity.kind === 'movie' ? 'primary_release_year' : 'first_air_date_year', identity.year)

    const response = await request(query, { Accept: 'application/json', Authorization: `Bearer ${token}` })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('TMDB search unavailable')
    }
    const result = tmdbSearchResponseSchema.safeParse(JSON.parse((await readBody(response)).toString('utf8')))
    if (!result.success) throw new Error('TMDB search unavailable')
    const posterPath = findPosterPath(result.data.results, identity)
    if (!posterPath) return null

    const image = await request(new URL(`https://image.tmdb.org/t/p/w342${posterPath}`))
    const contentType = image.headers.get('content-type')?.split(';')[0].trim()
    if (!image.ok || (contentType !== 'image/jpeg' && contentType !== 'image/png')) {
      await image.body?.cancel()
      throw new Error('TMDB poster unavailable')
    }
    return { contentType, body: await readBody(image) }
  }

  function startNext() {
    if (active >= MAX_ACTIVE_LOOKUPS) return
    const task = queue.shift()
    if (!task) return
    active += 1
    void task().finally(() => {
      active -= 1
      startNext()
    })
  }

  return function lookupPoster(identity: PosterIdentity) {
    const { key } = identity
    const existing = cache.get(key)
    if (existing && existing.expiresAt > now()) return Promise.resolve(existing.poster)
    const queued = pending.get(key)
    if (queued) return queued
    if (pending.size >= MAX_PENDING_LOOKUPS) return Promise.resolve(null)

    const result = new Promise<Poster | null>((resolve) => {
      queue.push(async () => {
        try {
          const poster = await fetchPoster(identity)
          if (cache.size >= MAX_CACHED_POSTERS && !cache.has(key)) {
            const oldest = cache.keys().next()
            if (!oldest.done) cache.delete(oldest.value)
          }
          cache.set(key, { poster, expiresAt: now() + (poster ? POSTER_TTL : MISS_TTL) })
          resolve(poster)
        } catch {
          resolve(null)
        } finally {
          pending.delete(key)
        }
      })
    })
    pending.set(key, result)
    startNext()
    return result
  }
}
