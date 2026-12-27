import { createHash, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import { rankAvFitResults } from './av-fit.js'
import { buildFeedUrl, parseRssFeed, validateRecommendedFeedUrl } from './feed.js'
import { APP_VERSION, config, PROJECT_ROOT, WEBOS_DOWNLOAD_PATH, WEBOS_PACKAGE_FILE } from './config.ts'
import { createRadarPosterLookup, radarPosterIdentity, readTmdbToken } from './radar-posters.js'
import { addRadarTorrent } from './radar-transmission.js'
import { getRadarLibraryMatches, handleRelayApi, startAutoPromotion } from './relay.js'

const DIST_DIR = path.join(PROJECT_ROOT, 'dist')
const { feedConfigPath: CONFIG_PATH, host: HOST, port: PORT } = config
const UPSTREAM_TIMEOUT_MS = 15_000
const MAX_FEED_BYTES = 2 * 1024 * 1024
const CACHE_TTL_MS = 60_000
const RADAR_CSRF_TOKEN = randomBytes(24).toString('base64url')
const RECOMMENDED_FEED_KEY = Symbol('recommended')
const lookupRadarPoster = createRadarPosterLookup()

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

const cache = new Map()

function setSecurityHeaders(response) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
}

function sendJson(response, statusCode, payload) {
  setSecurityHeaders(response)
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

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

async function fetchXml(url) {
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
    if (error.name === 'AbortError') throw new Error('The feed service timed out.')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

function itemId(item) {
  return createHash('sha256').update(item.sourceKey).digest('hex').slice(0, 20)
}

function publicItem(item) {
  return {
    id: itemId(item),
    title: item.title,
    size: item.size,
    category: item.category,
    seeders: item.seeders,
    leechers: item.leechers,
    publishedAt: item.publishedAt,
    publishedLabel: item.publishedLabel,
  }
}

async function getFeed(query) {
  const key = query || RECOMMENDED_FEED_KEY
  const cached = cache.get(key)
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) return cached.payload

  const recommendedFeedUrl = await readConfiguredFeedUrl()
  const upstreamUrl = buildFeedUrl(recommendedFeedUrl, query)
  const [xml, token] = await Promise.all([fetchXml(upstreamUrl), query ? readTmdbToken() : ''])
  const feed = parseRssFeed(xml)
  const sources = new Map()
  const posters = new Map()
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
  const payload = {
    mode: query ? 'search' : 'recommended',
    query,
    fetchedAt: new Date().toISOString(),
    lastBuildDate: feed.lastBuildDate,
    posterArtEnabled: Boolean(token),
    items: query ? rankAvFitResults(items, query) : items,
  }
  if (cache.size >= 100 && !cache.has(key)) cache.delete(cache.keys().next().value)
  cache.set(key, { cachedAt: Date.now(), payload, sources, posters })
  return payload
}

async function serveRadarPoster(response, key) {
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

function findCachedSource(id) {
  for (const entry of cache.values()) {
    const source = entry.sources?.get(id)
    if (source) return source
  }
  return null
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 16 * 1024) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 })
  }
}

function verifyRadarMutation(request) {
  if (request.headers['x-csrf-token'] !== RADAR_CSRF_TOKEN) {
    throw Object.assign(new Error('Refresh Radar and try again.'), { statusCode: 403 })
  }

  const origin = request.headers.origin
  if (origin && new URL(origin).host !== request.headers.host) {
    throw Object.assign(new Error('Cross-origin requests are not allowed.'), { statusCode: 403 })
  }
}

async function serveStatic(request, response, pathname) {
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

async function serveWebOsPackage(request, response) {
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

async function handleRequest(request, response) {
  if (!isPrivateClient(request.socket.remoteAddress)) {
    sendJson(response, 403, { error: 'Reel Universe is available only on the local network.' })
    return
  }

  let url
  try {
    url = new URL(request.url, 'http://reel-radar.local')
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
      sendJson(response, 200, { status: 'ok', app: 'Reel Universe', version: APP_VERSION, feedConfigured: true })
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
          console.error('[Reel Radar] Movie library search failed:', error.message)
          return sendJson(response, 503, { error: 'The movie library could not be checked.' })
        }
      }
      sendJson(response, 200, { ...await getFeed(query), csrfToken: RADAR_CSRF_TOKEN })
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/radar/transmission') {
      verifyRadarMutation(request)
      const body = await readJsonBody(request)
      if (typeof body.itemId !== 'string' || !/^[a-f0-9]{20}$/.test(body.itemId)) {
        sendJson(response, 400, { error: 'A valid Radar release is required.' })
        return
      }

      const source = findCachedSource(body.itemId)
      if (!source) {
        sendJson(response, 404, { error: 'This release expired from Radar. Refresh the feed and try again.' })
        return
      }

      sendJson(response, 200, await addRadarTorrent(source, {
        allowLibraryDuplicate: body.allowLibraryDuplicate === true,
      }))
      return
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
      await serveStatic(request, response, url.pathname)
      return
    }

    sendJson(response, 404, { error: 'Not found.' })
  } catch (error) {
    const statusCode = error.statusCode || 502
    if (statusCode >= 500) console.error(`[${new Date().toISOString()}] ${request.method} ${url.pathname}: ${error.message}`)
    const message = error.code === 'ENOENT'
      ? 'The private feed configuration is missing on the server.'
      : error.message || 'Reel Universe hit an unexpected error.'
    sendJson(response, statusCode, { error: message })
  }
}

const server = createServer(handleRequest)
server.listen(PORT, HOST, () => {
  console.log(`Reel Universe listening on http://${HOST}:${PORT}`)
  console.log(`Feed credentials loaded from ${CONFIG_PATH.replace(homedir(), '~')}`)
  startAutoPromotion()
})
