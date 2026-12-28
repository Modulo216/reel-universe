import { createHash, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { uptime as hostUptime } from 'node:os'
import path from 'node:path'
import type { AppStatusResponse, RadarFeedResponse, RadarRelease } from '../shared/api.ts'
import { rankAvFitResults } from './av-fit.ts'
import { buildFeedUrl, parseRssFeed, validateRecommendedFeedUrl } from './feed.ts'
import { APP_VERSION, config, PROJECT_ROOT, WEBOS_DOWNLOAD_PATH, WEBOS_PACKAGE_FILE } from './config.ts'
import { createRadarPosterLookup, radarPosterIdentity, readTmdbToken } from './radar-posters.ts'
import { addRadarTorrent } from './radar-transmission.ts'
import { errorStatus, readJsonBody, sendJson, setSecurityHeaders, verifyMutationRequest } from './http.ts'
import { getRadarLibraryMatches, handleRelayApi } from './relay.ts'
import { radarHandoffSchema } from './schemas/http.ts'

const DIST_DIR = path.join(PROJECT_ROOT, 'dist')
const CONFIG_PATH = config.feedConfigPath
const UPSTREAM_TIMEOUT_MS = 15_000
const MAX_FEED_BYTES = 2 * 1024 * 1024
const CACHE_TTL_MS = 60_000
const RADAR_CSRF_TOKEN = randomBytes(24).toString('base64url')
const RECOMMENDED_FEED_KEY = Symbol('recommended')
const lookupRadarPoster = createRadarPosterLookup()

const MIME_TYPES: Partial<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

type FeedItem = ReturnType<typeof parseRssFeed>['items'][number]
type RadarSource = { sourceUrl: string; title: string }
type FeedPayload = Omit<RadarFeedResponse, 'csrfToken'>
type PosterIdentity = NonNullable<ReturnType<typeof radarPosterIdentity>>

const cache = new Map<string | symbol, {
  cachedAt: number
  payload: FeedPayload
  sources: Map<string, RadarSource>
  posters: Map<string, PosterIdentity>
}>()

function normalizedAddress(address = '') {
  return address.replace(/^::ffff:/, '')
}

function isPrivateClient(address = '') {
  const value = normalizedAddress(address)
  if (value === '::1' || value === '127.0.0.1') return true
  if (/^10\./.test(value) || /^192\.168\./.test(value)) return true
  const match = value.match(/^172\.(\d+)\./)
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31)
}

async function readConfiguredFeedUrl() {
  const value = await readFile(CONFIG_PATH, 'utf8')
  return validateRecommendedFeedUrl(value)
}

async function fetchXml(url: string) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br',
        'User-Agent': 'ReelRadar/0.1 (private LAN feed reader)',
      },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`The feed service returned HTTP ${response.status}.`)

    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('xml')) throw new Error('The feed service returned an unexpected response.')

    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > MAX_FEED_BYTES) throw new Error('The feed response was unexpectedly large.')
    return buffer.toString('utf8')
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('The feed service timed out.')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

function itemId(item: FeedItem) {
  return createHash('sha256').update(item.sourceKey).digest('hex').slice(0, 20)
}

function publicItem(item: FeedItem): RadarRelease {
  return {
    id: itemId(item),
    title: item.title,
    size: item.size,
    category: item.category,
    seeders: item.seeders,
    leechers: item.leechers,
    publishedAt: item.publishedAt,
    publishedLabel: item.publishedLabel,
    iptorrentsUrl: item.iptorrentsUrl,
  }
}

async function getFeed(query: string): Promise<FeedPayload> {
  const key = query || RECOMMENDED_FEED_KEY
  const cached = cache.get(key)
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) return cached.payload

  const recommendedFeedUrl = await readConfiguredFeedUrl()
  const upstreamUrl = buildFeedUrl(recommendedFeedUrl, query)
  const [xml, token] = await Promise.all([fetchXml(upstreamUrl), query ? readTmdbToken() : ''])
  const feed = parseRssFeed(xml)
  const sources = new Map<string, RadarSource>()
  const posters = new Map<string, PosterIdentity>()
  const items = feed.items.map((item) => {
    const publicRelease = publicItem(item)
    sources.set(publicRelease.id, { sourceUrl: item.sourceUrl, title: item.title })
    const poster = token ? radarPosterIdentity(item) : null
    if (poster) {
      posters.set(poster.key, poster)
      publicRelease.posterUrl = `/api/radar/posters/${poster.key}`
    }
    return publicRelease
  })
  const payload: FeedPayload = {
    mode: query ? 'search' : 'recommended',
    query,
    fetchedAt: new Date().toISOString(),
    lastBuildDate: feed.lastBuildDate,
    posterArtEnabled: Boolean(token),
    items: query ? rankAvFitResults(items, query) : items,
  }
  if (cache.size >= 100 && !cache.has(key)) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(key, { cachedAt: Date.now(), payload, sources, posters })
  return payload
}

async function serveRadarPoster(response: ServerResponse, key: string) {
  for (const entry of cache.values()) {
    const identity = entry.posters.get(key)
    if (!identity) continue
    const poster = await lookupRadarPoster(identity)
    if (!poster) break

    setSecurityHeaders(response)
    response.writeHead(200, {
      'Content-Type': poster.contentType,
      'Content-Length': poster.body.length,
      'Cache-Control': 'private, max-age=3600',
    })
    return response.end(poster.body)
  }
  return sendJson(response, 404, { error: 'Poster unavailable.' })
}

function findCachedSource(id: string) {
  for (const entry of cache.values()) {
    const source = entry.sources?.get(id)
    if (source) return source
  }
  return null
}

async function serveStatic(request: IncomingMessage, response: ServerResponse, pathname: string) {
  let decodedPath
  try {
    decodedPath = decodeURIComponent(pathname)
  } catch {
    response.writeHead(400)
    response.end('Bad request')
    return
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '')
  let filePath = path.resolve(DIST_DIR, relativePath)
  if (!filePath.startsWith(`${DIST_DIR}${path.sep}`) && filePath !== path.join(DIST_DIR, 'index.html')) {
    response.writeHead(403)
    response.end('Forbidden')
    return
  }

  try {
    const info = await stat(filePath)
    if (!info.isFile()) throw new Error('Not a file')
  } catch {
    filePath = path.join(DIST_DIR, 'index.html')
  }

  try {
    const body = await readFile(filePath)
    setSecurityHeaders(response)
    response.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': path.basename(filePath) === 'index.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    if (request.method === 'HEAD') response.end()
    else response.end(body)
  } catch {
    response.writeHead(404)
    response.end('Not found')
  }
}

async function serveWebOsPackage(request: IncomingMessage, response: ServerResponse) {
  const body = await readFile(WEBOS_PACKAGE_FILE).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!body) return sendJson(response, 404, { error: 'Build the webOS launcher on the server with npm run package:webos.' })

  setSecurityHeaders(response)
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${path.basename(WEBOS_PACKAGE_FILE)}"`,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  response.end(request.method === 'HEAD' ? undefined : body)
}

export async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  if (!isPrivateClient(request.socket.remoteAddress)) {
    sendJson(response, 403, { error: 'Reel Universe is available only on the local network.' })
    return
  }

  let url
  try {
    url = new URL(request.url ?? '', 'http://reel-radar.local')
  } catch {
    return sendJson(response, 400, { error: 'Invalid request URL.' })
  }

  try {
    if (url.pathname === WEBOS_DOWNLOAD_PATH && (request.method === 'GET' || request.method === 'HEAD')) {
      return await serveWebOsPackage(request, response)
    }

    if (url.pathname.startsWith('/api/relay/') || url.pathname === '/api/library' || url.pathname.startsWith('/api/library/')) {
      setSecurityHeaders(response)
      await handleRelayApi(request, response, url)
      return
    }

    if (request.method === 'GET' && url.pathname === '/api/status') {
      await readConfiguredFeedUrl()
      sendJson(response, 200, {
        status: 'ok', app: 'Reel Universe', version: APP_VERSION, feedConfigured: true,
        hostUptimeSeconds: Math.floor(hostUptime()), backendUptimeSeconds: Math.floor(process.uptime()),
      } satisfies AppStatusResponse)
      return
    }

    const posterMatch = /^\/api\/radar\/posters\/([a-f0-9]{24})$/.exec(url.pathname)
    if (request.method === 'GET' && posterMatch) return await serveRadarPoster(response, posterMatch[1])

    if (request.method === 'GET' && ['/api/feed', '/api/radar/library-matches'].includes(url.pathname)) {
      const query = (url.searchParams.get('q') || '').trim()
      if (query.length > 120) {
        sendJson(response, 400, { error: 'Search terms must be 120 characters or fewer.' })
        return
      }
      if (url.pathname === '/api/radar/library-matches') {
        try {
          return sendJson(response, 200, await getRadarLibraryMatches(query))
        } catch (error) {
          console.error('[Reel Radar] Movie library search failed:', error instanceof Error ? error.message : String(error))
          return sendJson(response, 503, { error: 'The movie library could not be checked.' })
        }
      }
      sendJson(response, 200, { ...await getFeed(query), csrfToken: RADAR_CSRF_TOKEN } satisfies RadarFeedResponse)
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/radar/transmission') {
      verifyMutationRequest(request, RADAR_CSRF_TOKEN, 'Refresh Radar and try again.')
      const body = radarHandoffSchema.safeParse(await readJsonBody(request, 16 * 1024))
      if (!body.success) {
        sendJson(response, 400, { error: 'A valid Radar release is required.' })
        return
      }

      const source = findCachedSource(body.data.itemId)
      if (!source) {
        sendJson(response, 404, { error: 'This release expired from Radar. Refresh the feed and try again.' })
        return
      }

      sendJson(response, 200, await addRadarTorrent(source, {
        allowLibraryDuplicate: body.data.allowLibraryDuplicate,
      }))
      return
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
      await serveStatic(request, response, url.pathname)
      return
    }

    sendJson(response, 404, { error: 'Not found.' })
  } catch (error) {
    const statusCode = errorStatus(error, 502)
    const detail = error instanceof Error ? error.message : ''
    if (statusCode >= 500) console.error(`[${new Date().toISOString()}] ${request.method} ${url.pathname}: ${detail}`)
    const message = error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'The private feed configuration is missing on the server.'
      : detail || 'Reel Universe hit an unexpected error.'
    sendJson(response, statusCode, { error: message })
  }
}
