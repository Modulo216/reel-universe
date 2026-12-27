import { realpath, stat } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { config } from './config.ts'
import { findStorageMount } from './storage.ts'
import { verifyMediaFile } from './media-verification.ts'
import { findMovieSearchMatches, MOVIE_DIR } from './movie-library.ts'
import { resolvePlaybackDestination } from './playback-devices.js'
import { fetchPlexPoster, findPlexLibraryForFolder, isPlexPosterPath, playInPlex, plexRequest, plexWebMovieUrl } from './plex-playback.js'
import {
  analyzeVideoFile, isPathInside, MIN_VIDEO_SIZE, promoteSelectedFiles, settleCompletedTorrentFiles as settleTorrentFiles,
} from './relay-promotion.ts'
import { getRelayDownloads, publicPlexState, publicTorrent, readRelayTorrents } from './relay-torrents.ts'
import { getTransmissionState, transmissionRpc } from './transmission.ts'
import { TRANSMISSION_ACTIVITY_FIELDS } from './transmission-diagnostics.ts'

export { isPromotionHardLink } from './relay-promotion.ts'
export { evaluateRemovalClearance, getRelayDownloads, mapActiveDownload } from './relay-torrents.ts'
export { transmissionRpc } from './transmission.ts'

const { storageRoot: STORAGE_ROOT, storageUuid: EXPECTED_UUID, downloadDir: TORRENT_BASE } = config
const CSRF_TOKEN = randomBytes(24).toString('base64url')
const AUTO_PROMOTE_INTERVAL_MS = 15_000
const TRANSMISSION_SEEDING = 6
const LIBRARY_FIELDS = ['hashString', 'name', 'percentDone', 'downloadDir', 'files', 'fileStats', 'status', 'addedDate', 'doneDate']
const POSTER_WINDOW_MS = 5 * 60_000

let plexCache = { expiresAt: 0, value: null }
let libraryPosters = { expiresAt: 0, paths: new Map() }

function invalidatePlexCache() {
  plexCache = { expiresAt: 0, value: null }
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

async function getMountState() {
  const { uuid, source } = await findStorageMount(STORAGE_ROOT)
  return { mounted: Boolean(EXPECTED_UUID && uuid === EXPECTED_UUID), uuid, source, expectedUuid: EXPECTED_UUID || null }
}

async function getPlexIndexedPaths(sectionKey) {
  const indexedPaths = new Map()
  const pageSize = 200
  let start = 0

  for (let page = 0; page < 50; page += 1) {
    const payload = await plexRequest(`/library/sections/${sectionKey}/all`, {
      query: { 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': pageSize },
    })
    const container = payload.MediaContainer || {}
    const metadata = asArray(container.Metadata)

    indexPlexMedia(indexedPaths, metadata)

    const total = Number(container.totalSize ?? container.size ?? metadata.length)
    start += metadata.length
    if (metadata.length === 0 || start >= total) break
  }

  return indexedPaths
}

export function indexPlexMedia(indexedPaths, metadata) {
  for (const item of metadata) {
    const ratingKey = String(item.ratingKey ?? '')
    const posterPath = isPlexPosterPath(item.thumb) && item.thumb.split('/')[3] === ratingKey ? item.thumb : null
    for (const [mediaIndex, media] of asArray(item.Media).entries()) {
      let offset = 0
      for (const part of asArray(media.Part)) {
        if (typeof part.file === 'string' && path.isAbsolute(part.file)) {
          indexedPaths.set(path.resolve(part.file), {
            ratingKey: /^\d+$/.test(ratingKey) ? ratingKey : null,
            mediaIndex,
            offset,
            title: item.title,
            year: item.year,
            posterPath,
          })
        }
        const duration = Number(part.duration)
        offset = offset !== null && Number.isFinite(duration) && duration > 0 ? offset + duration : null
      }
    }
  }
}

async function getPlexState({ force = false } = {}) {
  const cached = plexCache
  if (!force && cached.value && cached.expiresAt > Date.now()) return cached.value

  let value
  try {
    const payload = await plexRequest('/library/sections')
    const sections = asArray(payload.MediaContainer?.Directory)
    const section = findPlexLibraryForFolder(sections, MOVIE_DIR)
      || sections.find((candidate) => candidate.type === 'movie')

    if (!section) throw new Error('No Plex movie library was found.')
    const indexedPaths = await getPlexIndexedPaths(section.key)
    value = {
      configured: true,
      online: true,
      libraryKey: String(section.key),
      libraryTitle: section.title || 'Movies',
      scanning: Boolean(Number(section.refreshing)),
      indexedPaths,
      error: null,
    }
  } catch (error) {
    value = {
      configured: error.code !== 'ENOENT',
      online: false,
      libraryKey: null,
      libraryTitle: null,
      scanning: false,
      indexedPaths: new Map(),
      error: error.code === 'ENOENT' ? 'Plex token is not configured.' : error.message,
    }
  }

  // A lookup that starts before promotion must not repopulate the invalidated cache.
  if (plexCache === cached) plexCache = { expiresAt: Date.now() + 20_000, value }
  return value
}

function asArray(value) {
  if (Array.isArray(value)) return value
  return value ? [value] : []
}

export function getRelayTorrents(ids = undefined, {
  rpc,
  settleFiles = settleCompletedTorrentFiles,
  getPlex = getPlexState,
} = {}) {
  return readRelayTorrents(ids, { rpc, settleFiles, getPlex })
}

function isSeedingDownload(torrent) {
  return torrent.status === TRANSMISSION_SEEDING && torrent.percentDone >= 1 && /^[a-f0-9]{40}$/i.test(torrent.hashString)
}

export async function getLibraryItems({
  hash, fileIndex, rpc = transmissionRpc, getPlex = getPlexState,
  inspectFile = analyzeVideoFile, verifyFile = verifyMediaFile,
} = {}) {
  const [{ torrents = [] }, plex] = await Promise.all([
    rpc('torrent-get', { fields: LIBRARY_FIELDS, ...(hash ? { ids: [hash] } : {}) }),
    getPlex({ force: Boolean(hash) }),
  ])
  const seeding = torrents.filter((torrent) => isSeedingDownload(torrent) && (!hash || torrent.hashString === hash))
  seeding.sort((a, b) => (b.doneDate || b.addedDate) - (a.doneDate || a.addedDate))
  const posterPaths = new Map()

  const groups = await Promise.all(seeding.map((torrent) => Promise.all(
    (torrent.files || []).map(async (file, index) => {
      if ((fileIndex !== undefined && index !== fileIndex) || !(file.bytesCompleted >= file.length)) return null
      const video = await inspectFile(torrent, file, index, plex)
      if (!video?._source) return null

      const media = video.state === 'promoted' ? plex.indexedPaths.get(video._destination) : null
      let playStatus = 'ready'
      if (video.state !== 'promoted') playStatus = 'unpromoted'
      else if (!plex.online) playStatus = 'offline'
      else if (!media?.ratingKey) playStatus = 'indexing'
      else if (media.offset === null) playStatus = 'multipart'

      const item = {
        id: `${torrent.hashString}:${index}`,
        title: media?.title || (torrent.files.length === 1 ? torrent.name : path.parse(video.name).name),
        year: Number(media?.year) || null,
        name: video.name,
        size: video.size,
        completedAt: torrent.doneDate || torrent.addedDate,
        playStatus,
      }
      if (hash) return { ...item, media }
      if (media?.posterPath) {
        const key = createHash('sha256').update(media.posterPath).digest('hex').slice(0, 24)
        posterPaths.set(key, media.posterPath)
        item.posterUrl = `/api/library/posters/${key}`
      }
      const verification = await verifyFile(video._source)
      return {
        ...item,
        verification: {
          state: verification.state,
          summary: verification.summary,
          durationSeconds: verification.durationSeconds,
          warnings: verification.warnings,
        },
      }
    }),
  )))
  return { items: groups.flat().filter(Boolean), plexOnline: plex.online, posterPaths }
}

async function handleLibraryPoster(response, key) {
  const posterPath = libraryPosters.expiresAt > Date.now() ? libraryPosters.paths.get(key) : null
  if (!posterPath) return sendJson(response, 404, { error: 'Poster not found.' })

  let image
  try {
    image = await fetchPlexPoster(posterPath)
  } catch (error) {
    return sendJson(response, error.statusCode || 502, { error: 'Plex poster is unavailable.' })
  }
  response.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': image.length,
    'Cache-Control': 'private, max-age=3600',
  })
  response.end(image)
}

function moviePlaybackId(filePath) {
  return `movie:${createHash('sha256').update(filePath).digest('hex').slice(0, 24)}`
}

export async function getRadarLibraryMatches(query, { movieDir = MOVIE_DIR, readDirectory } = {}) {
  const files = await findMovieSearchMatches(query, { movieDir, readDirectory })
  const names = new Set()
  const duplicateNames = new Set()
  for (const { filename } of files) {
    if (names.has(filename)) duplicateNames.add(filename)
    names.add(filename)
  }

  return {
    matches: [...names],
    playbackMatches: files.map(({ filename, filePath }) => ({
      filename,
      id: moviePlaybackId(filePath),
      ...(duplicateNames.has(filename) ? { folder: path.relative(movieDir, path.dirname(filePath)) || 'Movies' } : {}),
    })),
    csrfToken: CSRF_TOKEN,
  }
}

export async function resolveRadarMoviePlayback(id, { getPlex = getPlexState, movieDir = MOVIE_DIR } = {}) {
  const plex = await getPlex({ force: true })
  if (!plex.online) throw Object.assign(new Error('Plex is unavailable.'), { statusCode: 503 })

  for (const [filePath, media] of plex.indexedPaths) {
    if (!isPathInside(movieDir, filePath) || moviePlaybackId(filePath) !== id) continue
    if (!media.ratingKey || media.offset === null) break
    const [resolvedPath, file] = await Promise.all([
      realpath(filePath).catch(() => null),
      stat(filePath).catch(() => null),
    ])
    if (resolvedPath !== filePath || !file?.isFile()) {
      throw Object.assign(new Error('This movie file is no longer available. Search again to refresh the matches.'), { statusCode: 404 })
    }
    return media
  }

  throw Object.assign(new Error('This movie file is not ready to play in Plex.'), { statusCode: 409 })
}

async function handleLibraryPlay(request, response) {
  verifyMutationRequest(request)
  const body = await readJsonBody(request)
  const id = typeof body?.id === 'string' ? body.id : ''
  const download = /^([a-f0-9]{40}):(\d{1,8})$/i.exec(id)
  const movie = /^movie:[a-f0-9]{24}$/.test(id)
  if (!download && !movie) return sendJson(response, 400, { error: 'Select a valid library item.' })
  if (!(await getMountState()).mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
  const { tv, tvs } = await resolvePlaybackDestination(request.socket.remoteAddress, { tvId: body.tvId })

  let media
  if (movie) {
    media = await resolveRadarMoviePlayback(id)
  } else {
    const { items: [item] } = await getLibraryItems({ hash: download[1], fileIndex: Number(download[2]) })
    if (!item) return sendJson(response, 404, { error: 'This download is no longer seeding.' })
    if (item.playStatus !== 'ready') return sendJson(response, 409, { error: 'This file is not ready in Plex. Refresh Reel Library and try again.' })
    media = item.media
  }

  if (tv) return sendJson(response, 200, await playInPlex(media, tv))
  return sendJson(response, 200, { status: 'choose-destination', browserUrl: await plexWebMovieUrl(media), tvs })
}

export function settleCompletedTorrentFiles(torrent, options) {
  return settleTorrentFiles(torrent, { ...options, invalidatePlexCache })
}

export function startAutoPromotion() {
  let lastError

  async function scan() {
    try {
      if (!(await getMountState()).mounted) return
      const { torrents = [] } = await transmissionRpc('torrent-get', {
        fields: [
          ...TRANSMISSION_ACTIVITY_FIELDS, 'hashString', 'percentDone', 'leftUntilDone',
          'downloadDir', 'files', 'fileStats', 'doneDate',
        ],
      })
      torrents.sort((first, second) => second.doneDate - first.doneDate)

      let firstFailure
      for (const torrent of torrents) {
        const { error } = await settleCompletedTorrentFiles(torrent)
        firstFailure ||= error
      }
      if (firstFailure) throw new Error(firstFailure)
      lastError = null
    } catch (error) {
      if (lastError !== error.message) console.warn(`[Reel Relay] Auto-promotion: ${error.message}`)
      lastError = error.message
    } finally {
      setTimeout(scan, AUTO_PROMOTE_INTERVAL_MS).unref()
    }
  }

  void scan()
}

export async function removeTorrentAndData(hashString, { rpc = transmissionRpc, getMount = getMountState } = {}) {
  if (typeof hashString !== 'string' || !/^[a-f0-9]{40}$/i.test(hashString)) {
    throw Object.assign(new Error('A valid torrent hash is required. Refresh Relay and try again.'), { statusCode: 400 })
  }
  const hash = hashString.toLowerCase()

  const mount = await getMount()
  if (!mount.mounted) throw Object.assign(new Error('The expected storage drive is not mounted.'), { statusCode: 409 })

  const { torrents = [] } = await rpc('torrent-get', {
    ids: [hash],
    fields: ['id', 'hashString', 'name', 'percentDone', 'leftUntilDone', 'downloadDir'],
  })
  const torrent = torrents.find((candidate) => candidate.hashString === hash)
  if (!torrent) throw Object.assign(new Error('Torrent not found. Refresh Relay and try again.'), { statusCode: 404 })
  if (torrent.percentDone !== 1 || torrent.leftUntilDone !== 0) {
    throw Object.assign(new Error('Only completed torrents can be removed from Reel Relay.'), { statusCode: 409 })
  }

  const completedRoot = path.resolve(TORRENT_BASE)
  const downloadDir = path.resolve(torrent.downloadDir || '')
  if (!isPathInside(completedRoot, downloadDir)) {
    throw Object.assign(new Error('Torrent data is outside the completed-torrents directory.'), { statusCode: 409 })
  }

  await rpc('torrent-remove', {
    // Transmission can reassign numeric IDs, including between these RPC calls.
    ids: [hash],
    'delete-local-data': true,
  })

  return {
    torrentId: torrent.id,
    name: torrent.name,
    removed: true,
    deletedLocalData: true,
  }
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 64 * 1024) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 })
  }
}

function verifyMutationRequest(request) {
  if (request.headers['x-csrf-token'] !== CSRF_TOKEN) {
    throw Object.assign(new Error('Refresh the page and try again.'), { statusCode: 403 })
  }

  const origin = request.headers.origin
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== request.headers.host)) {
    throw Object.assign(new Error('Cross-origin requests are not allowed.'), { statusCode: 403 })
  }
}

export async function handleRelayApi(request, response, url) {
  try {
    if (request.method === 'GET' && url.pathname === '/api/library') {
      if (!(await getMountState()).mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
      const { items, plexOnline, posterPaths } = await getLibraryItems()
      libraryPosters = { expiresAt: Date.now() + POSTER_WINDOW_MS, paths: posterPaths }
      return sendJson(response, 200, { items, plexOnline, csrfToken: CSRF_TOKEN })
    }

    const poster = /^\/api\/library\/posters\/([a-f0-9]{24})$/.exec(url.pathname)
    if (request.method === 'GET' && poster) return await handleLibraryPoster(response, poster[1])

    if (request.method === 'POST' && url.pathname === '/api/library/play') {
      return await handleLibraryPlay(request, response)
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/status') {
      const [storage, transmission, plex] = await Promise.all([getMountState(), getTransmissionState(), getPlexState()])
      return sendJson(response, 200, {
        app: 'Reel Relay',
        storage,
        transmission,
        plex: publicPlexState(plex),
        csrfToken: CSRF_TOKEN,
        minimumVideoSize: MIN_VIDEO_SIZE,
      })
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/downloads') {
      const downloads = await getRelayDownloads()
      return sendJson(response, 200, { downloads, refreshedAt: new Date().toISOString() })
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/torrents') {
      const storage = await getMountState()
      if (!storage.mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
      const { torrents, downloads } = await getRelayTorrents()
      return sendJson(response, 200, {
        torrents: torrents.map(publicTorrent),
        downloads,
        refreshedAt: new Date().toISOString(),
      })
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/promote') {
      verifyMutationRequest(request)
      const body = await readJsonBody(request)
      if (!Number.isInteger(body.torrentId) || !Array.isArray(body.fileIndexes)) {
        return sendJson(response, 400, { error: 'torrentId and fileIndexes are required.' })
      }
      const result = await promoteSelectedFiles(body.torrentId, body.fileIndexes, {
        getMount: getMountState, getTorrents: getRelayTorrents, invalidatePlexCache,
      })
      return sendJson(response, result.failed ? 207 : 200, result)
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/remove') {
      verifyMutationRequest(request)
      const body = await readJsonBody(request)
      const result = await removeTorrentAndData(body?.hashString)
      return sendJson(response, 200, result)
    }

    return sendJson(response, 404, { error: 'Relay endpoint not found.' })
  } catch (error) {
    const statusCode = error.statusCode || 500
    if (statusCode >= 500) console.error(`[${new Date().toISOString()}]`, error)
    return sendJson(response, statusCode, { error: error.message || 'Unexpected server error.' })
  }
}
