import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { normalizeTitle } from './movie-library.js'
import { comparableTitle, parseTitle, sameTitle } from './search-relevance.js'

const TMDB_TOKEN_FILE = process.env.TMDB_TOKEN_FILE || new URL('../config/tmdb-read-token', import.meta.url)
const MAX_POSTER_BYTES = 512 * 1024
const MAX_CACHED_POSTERS = 80
const MAX_ACTIVE_LOOKUPS = 3
const MAX_PENDING_LOOKUPS = 32
const POSTER_TTL = 24 * 60 * 60_000
const MISS_TTL = 30 * 60_000

export async function readTmdbToken() {
  const token = (await readFile(TMDB_TOKEN_FILE, 'utf8').catch(() => '')).trim()
  return /^[A-Za-z0-9._-]+$/.test(token) ? token : ''
}

export function radarPosterIdentity({ title, category }) {
  const kind = /^movie(?:\/|$)/i.test(category) ? 'movie' : /^tv(?:\/|$)/i.test(category) ? 'tv' : null
  if (!kind || /\bpacks?\b/i.test(category) || typeof title !== 'string') return null

  const identity = parseTitle(title, { television: kind === 'tv' })
  const titleKey = identity.title.replace(/ /g, '')
  if (!titleKey || !identity.year || identity.isCollection || /\b(?:collection|trilogy|quadrilogy|duology|double feature)$/i.test(identity.lookupTitle)) return null

  const key = createHash('sha256').update(`${kind}:${titleKey}:${identity.year}`).digest('hex').slice(0, 24)
  return { key, kind, title: identity.lookupTitle, comparableTitle: identity.title, year: identity.year }
}

function findPosterPath(results, identity) {
  const matches = new Map()
  for (const result of results) {
    const movie = identity.kind === 'movie'
    const date = movie ? result.release_date : result.first_air_date
    const names = movie ? [result.title, result.original_title] : [result.name, result.original_name]
    if (!Number.isInteger(result.id) || date?.slice(0, 4) !== identity.year) continue
    if (names.some((name) => name && sameTitle(comparableTitle(normalizeTitle(name)), identity.comparableTitle))) {
      matches.set(result.id, { path: result.poster_path, votes: Number(result.vote_count) || 0 })
    }
  }
  const [first, second] = [...matches.values()].sort((left, right) => right.votes - left.votes)
  if (!first) return null
  // A short film or translated title can share the exact name and year with a widely cataloged feature.
  if (second && (first.votes < 100 || first.votes < 10 * Math.max(second.votes, 1))) return null

  return /^\/[A-Za-z0-9_-]+\.(?:jpe?g|png)$/i.test(first.path) ? first.path : null
}

async function readBody(response) {
  if (!response.body) throw new Error('TMDB response was empty')
  const chunks = []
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
  const cache = new Map()
  const pending = new Map()
  const queue = []
  let active = 0
  let retryAfter = 0

  async function request(url, headers) {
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

  async function fetchPoster(identity) {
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
    const { results } = JSON.parse((await readBody(response)).toString('utf8'))
    const posterPath = findPosterPath(results, identity)
    if (!posterPath) return null

    const image = await request(new URL(`https://image.tmdb.org/t/p/w342${posterPath}`))
    const contentType = image.headers.get('content-type')?.split(';')[0].trim()
    if (!image.ok || !['image/jpeg', 'image/png'].includes(contentType)) {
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

  return function lookupPoster(identity) {
    const { key } = identity
    const existing = cache.get(key)
    if (existing?.expiresAt > now()) return Promise.resolve(existing.poster)
    if (pending.has(key)) return pending.get(key)
    if (pending.size >= MAX_PENDING_LOOKUPS) return Promise.resolve(null)

    const result = new Promise((resolve) => {
      queue.push(async () => {
        try {
          const poster = await fetchPoster(identity)
          if (cache.size >= MAX_CACHED_POSTERS && !cache.has(key)) cache.delete(cache.keys().next().value)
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
