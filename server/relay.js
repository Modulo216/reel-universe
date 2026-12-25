import { link, lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { verifyMediaFile } from './media-verification.js'
import { findMovieSearchMatches, MOVIE_DIR } from './movie-library.js'
import { resolvePlaybackDestination } from './playback-devices.js'
import { fetchPlexPoster, isPlexPosterPath, playInPlex, plexRequest, plexWebMovieUrl } from './plex-playback.js'
import {
  describeStorageIo, sampleStorageIo, summarizeTorrentActivity, TRANSMISSION_ACTIVITY_FIELDS,
} from './transmission-diagnostics.js'

const execFileAsync = promisify(execFile)
const STORAGE_ROOT = '/storage'
const EXPECTED_UUID = '6729ebd2-3b51-4781-9a1e-1cf809336586'
const TORRENT_BASE = '/storage/torrents/complete'
const TRANSMISSION_RPC = 'http://127.0.0.1:9091/transmission/rpc'
const MIN_VIDEO_SIZE = 300 * 1024 * 1024
const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.avi'])
const CSRF_TOKEN = randomBytes(24).toString('base64url')
const AUTO_PROMOTE_INTERVAL_MS = 15_000
const TRANSMISSION_SEEDING = 6
const LIBRARY_FIELDS = ['hashString', 'name', 'percentDone', 'downloadDir', 'files', 'fileStats', 'status', 'addedDate', 'doneDate']
const RELAY_DOWNLOAD_FIELDS = [
  ...TRANSMISSION_ACTIVITY_FIELDS, 'name', 'percentDone', 'totalSize', 'eta', 'leftUntilDone',
  'isStalled', 'error', 'errorString', 'addedDate', 'activityDate',
]
const POSTER_WINDOW_MS = 5 * 60_000

function configuredThreshold(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

const REEL_CLEAR_SEED_DAYS = configuredThreshold(process.env.REEL_CLEAR_SEED_DAYS, 14)
const REEL_CLEAR_RATIO = configuredThreshold(process.env.REEL_CLEAR_RATIO, 1)

let transmissionSessionId = ''
let lastTorrentActivity = null
let torrentBaseReal = null
let plexCache = { expiresAt: 0, value: null }
let libraryPosters = { expiresAt: 0, paths: new Map() }
const autoPromotionInFlight = new Map()

export function evaluateRemovalClearance(torrent, promotionState, {
  seedDays = REEL_CLEAR_SEED_DAYS,
  ratio = REEL_CLEAR_RATIO,
} = {}) {
  const seedSecondsThreshold = configuredThreshold(seedDays, REEL_CLEAR_SEED_DAYS) * 86_400
  const ratioThreshold = configuredThreshold(ratio, REEL_CLEAR_RATIO)
  const seedTimeMet = Math.max(0, Number(torrent?.secondsSeeding) || 0) >= seedSecondsThreshold
  const ratioMet = Math.max(0, Number(torrent?.uploadRatio) || 0) >= ratioThreshold
  const eligible = promotionState === 'promoted' && (seedTimeMet || ratioMet)

  return {
    eligible,
    seedTimeMet,
    ratioMet,
    reason: eligible ? (seedTimeMet && ratioMet ? 'both' : (seedTimeMet ? 'seed-time' : 'ratio')) : null,
  }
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
  try {
    const { stdout } = await execFileAsync('/usr/bin/findmnt', ['-rn', '-M', STORAGE_ROOT, '-o', 'UUID,SOURCE'])
    const [uuid = '', source = ''] = stdout.trim().split(/\s+/, 2)
    return {
      mounted: uuid === EXPECTED_UUID,
      uuid: uuid || null,
      source: source || null,
      expectedUuid: EXPECTED_UUID,
    }
  } catch {
    return { mounted: false, uuid: null, source: null, expectedUuid: EXPECTED_UUID }
  }
}

async function logTransmissionTimeout(method, startedAt, storageBefore) {
  const at = new Date()
  const elapsedMs = Math.round(performance.now() - startedAt)
  const last = lastTorrentActivity
  const [before, after] = await Promise.all([storageBefore, sampleStorageIo(STORAGE_ROOT)])
  console.warn('[Reel Universe] Transmission RPC timeout', JSON.stringify({
    at: at.toISOString(),
    method,
    elapsedMs,
    transmission: last && {
      sampledAt: new Date(last.sampledAtMs).toISOString(),
      ageMs: Math.max(0, at.getTime() - last.sampledAtMs),
      downloadBytesPerSecond: last.downloadBytesPerSecond,
      peerConnections: last.peerConnections,
      sendingPeers: last.sendingPeers,
      activeDownloads: last.activeDownloads,
    },
    disk: describeStorageIo(before, after),
  }))
}

export async function transmissionRpc(method, args = {}) {
  const startedAt = performance.now()
  const storageBefore = sampleStorageIo(STORAGE_ROOT)
  let signal
  const request = () => {
    signal = AbortSignal.timeout(7_000)
    return fetch(TRANSMISSION_RPC, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(transmissionSessionId ? { 'X-Transmission-Session-Id': transmissionSessionId } : {}),
      },
      body: JSON.stringify({ method, arguments: args }),
      signal,
    })
  }

  try {
    let response = await request()
    if (response.status === 409) {
      transmissionSessionId = response.headers.get('x-transmission-session-id') || ''
      if (!transmissionSessionId) throw new Error('Transmission did not provide an RPC session ID.')
      response = await request()
    }

    if (!response.ok) throw new Error(`Transmission RPC returned HTTP ${response.status}.`)
    const payload = await response.json()
    if (payload.result !== 'success') throw new Error(payload.result || 'Transmission RPC request failed.')
    const result = payload.arguments || {}
    if (method === 'torrent-get' && args.ids === undefined && Array.isArray(result.torrents)
      && result.torrents.every((torrent) => TRANSMISSION_ACTIVITY_FIELDS.every((field) => Number.isFinite(torrent?.[field])))) {
      lastTorrentActivity = summarizeTorrentActivity(result.torrents)
    }
    return result
  } catch (error) {
    if (error.name === 'TimeoutError' || signal?.reason?.name === 'TimeoutError') {
      void logTransmissionTimeout(method, startedAt, storageBefore)
    }
    throw error
  }
}

async function getTransmissionState() {
  try {
    const session = await transmissionRpc('session-get')
    return { online: true, version: session.version || null }
  } catch (error) {
    return { online: false, version: null, error: error.message }
  }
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
    const normalizedMovieDir = path.resolve(MOVIE_DIR)
    const section = sections.find((candidate) => asArray(candidate.Location).some((location) => path.resolve(location.path) === normalizedMovieDir))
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

function publicPlexState(plex) {
  return {
    configured: plex.configured,
    online: plex.online,
    libraryTitle: plex.libraryTitle,
    scanning: plex.scanning,
    error: plex.error,
  }
}

async function getTorrentBaseReal() {
  if (!torrentBaseReal) torrentBaseReal = await realpath(TORRENT_BASE)
  return torrentBaseReal
}

function isPathInside(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function asArray(value) {
  if (Array.isArray(value)) return value
  return value ? [value] : []
}

export async function isPromotionHardLink(source, destination, destinationStat) {
  try {
    const [sourceStat, targetStat] = await Promise.all([lstat(source), destinationStat ?? lstat(destination)])
    return sourceStat.isFile() && targetStat.isFile() && source !== destination
      && sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino
      && (await realpath(destination)) === destination
  } catch {
    return false
  }
}

function plexFileState(destination, plex) {
  if (!plex?.online) return 'unavailable'
  return plex.indexedPaths.has(path.resolve(destination)) ? 'indexed' : 'pending'
}

async function analyzeVideoFile(torrent, file, index, plex) {
  const extension = path.extname(file.name).toLowerCase()
  const fileStats = torrent.fileStats?.[index]
  if (!VIDEO_EXTENSIONS.has(extension) || file.length <= MIN_VIDEO_SIZE || fileStats?.wanted === false) return null

  const publicFile = {
    index,
    name: path.basename(file.name),
    relativePath: file.name,
    size: file.length,
    bytesCompleted: file.bytesCompleted,
    destination: path.join(MOVIE_DIR, path.basename(file.name)),
    state: 'ready',
    message: 'Ready to promote',
    plexState: 'not-linked',
  }

  let source
  try {
    source = await realpath(path.resolve(torrent.downloadDir, file.name))
    const safeBase = await getTorrentBaseReal()
    if (!isPathInside(safeBase, source)) {
      return { ...publicFile, state: 'invalid', message: 'Source path is outside the completed-torrents directory' }
    }
    if (!(await stat(source)).isFile()) {
      return { ...publicFile, state: 'invalid', message: 'Source path is not a regular file' }
    }
  } catch {
    return { ...publicFile, state: 'missing', message: 'Downloaded file is missing' }
  }

  const destination = publicFile.destination
  try {
    const destinationStat = await lstat(destination)
    if (await isPromotionHardLink(source, destination, destinationStat)) {
      return {
        ...publicFile,
        state: 'promoted',
        message: 'Already promoted',
        plexState: plexFileState(destination, plex),
        _source: source,
        _destination: destination,
      }
    }
    return { ...publicFile, state: 'conflict', message: 'A different movie already uses this filename', _source: source, _destination: destination }
  } catch {
    return { ...publicFile, _source: source, _destination: destination }
  }
}

function analyzeTorrent(torrent, inspected, plex) {
  const files = inspected.map((file) => (file.state === 'promoted'
    ? { ...file, plexState: plexFileState(file.destination, plex) }
    : file))
  const promotedCount = files.filter((file) => file.state === 'promoted').length
  const plexIndexedCount = files.filter((file) => file.plexState === 'indexed').length
  const readyCount = files.filter((file) => file.state === 'ready').length
  const conflictCount = files.filter((file) => file.state === 'conflict').length

  let promotionState = 'ready'
  if (files.length === 0) promotionState = 'empty'
  else if (promotedCount === files.length) promotionState = 'promoted'
  else if (promotedCount > 0) promotionState = 'partial'
  else if (readyCount === 0 && conflictCount > 0) promotionState = 'blocked'

  const removalClearance = evaluateRemovalClearance(torrent, promotionState)

  return {
    id: torrent.id,
    hashString: torrent.hashString,
    name: torrent.name,
    percentDone: torrent.percentDone,
    status: torrent.status,
    downloadDir: torrent.downloadDir,
    totalSize: torrent.totalSize,
    addedDate: torrent.addedDate,
    doneDate: torrent.doneDate,
    secondsSeeding: torrent.secondsSeeding,
    uploadRatio: torrent.uploadRatio,
    uploadedEver: torrent.uploadedEver,
    rateUpload: torrent.rateUpload,
    promotionState,
    removalClearance,
    promotedCount,
    plexIndexedCount,
    plexSyncState: promotedCount === 0 ? 'not-linked' : (plexIndexedCount === promotedCount ? 'indexed' : 'pending'),
    readyCount,
    conflictCount,
    files,
  }
}

function publicFile(file) {
  const { _source, _destination, ...safeFile } = file
  return safeFile
}

function publicTorrent(torrent) {
  return { ...torrent, files: torrent.files.map(publicFile) }
}

export function mapActiveDownload(torrent) {
  const percentDone = Math.min(1, Math.max(0, Number(torrent?.percentDone) || 0))
  const totalSize = Math.max(0, Number(torrent?.totalSize) || 0)
  const reportedRemaining = Number(torrent?.leftUntilDone)
  const remainingSize = Number.isFinite(reportedRemaining) && reportedRemaining >= 0
    ? Math.min(totalSize || reportedRemaining, reportedRemaining)
    : Math.max(0, Math.round(totalSize * (1 - percentDone)))
  const eta = Number(torrent?.eta)

  return {
    id: torrent.id,
    name: torrent.name,
    status: Number(torrent.status) || 0,
    percentDone,
    totalSize,
    downloadedSize: Math.max(0, totalSize - remainingSize),
    remainingSize,
    rateDownload: Math.max(0, Number(torrent.rateDownload) || 0),
    etaSeconds: Number.isFinite(eta) && eta >= 0 ? eta : null,
    peersConnected: Math.max(0, Number(torrent.peersConnected) || 0),
    isStalled: Boolean(torrent.isStalled),
    errorCode: Number(torrent.error) || 0,
    error: String(torrent.errorString || ''),
    addedDate: Math.max(0, Number(torrent.addedDate) || 0),
    activityDate: Math.max(0, Number(torrent.activityDate) || 0),
  }
}

function hasCompletedDownload(torrent) {
  return torrent.percentDone >= 1 && !(torrent.leftUntilDone > 0)
}

function activeDownloads(torrents) {
  const downloadRank = { 4: 0, 3: 1, 2: 2, 1: 3, 0: 4 }
  return torrents.filter((torrent) => !hasCompletedDownload(torrent)).map(mapActiveDownload).sort((first, second) => (
    (downloadRank[first.status] ?? 5) - (downloadRank[second.status] ?? 5)
    || second.rateDownload - first.rateDownload
    || second.addedDate - first.addedDate
  ))
}

export async function getRelayDownloads({ rpc = transmissionRpc } = {}) {
  const { torrents = [] } = await rpc('torrent-get', { fields: RELAY_DOWNLOAD_FIELDS })
  return activeDownloads(torrents)
}

export async function getRelayTorrents(ids = undefined, {
  rpc = transmissionRpc,
  settleFiles = settleCompletedTorrentFiles,
  getPlex = getPlexState,
} = {}) {
  const fields = [
    ...RELAY_DOWNLOAD_FIELDS,
    'hashString',
    'downloadDir',
    'files',
    'fileStats',
    'doneDate',
    'secondsSeeding',
    'uploadRatio',
    'uploadedEver',
    'rateUpload',
  ]
  const args = { fields, ...(ids ? { ids } : {}) }
  const { torrents = [] } = await rpc('torrent-get', args)
  const completed = torrents.filter(hasCompletedDownload).sort((first, second) => second.doneDate - first.doneDate)
  const settled = await Promise.all(completed.map((torrent) => settleFiles(torrent)))
  const plex = await getPlex()
  const analyzed = completed.map((torrent, index) => analyzeTorrent(torrent, settled[index].files, plex))

  const rank = { ready: 0, partial: 1, blocked: 2, empty: 3, promoted: 4 }
  analyzed.sort((first, second) => (rank[first.promotionState] - rank[second.promotionState]) || (second.doneDate - first.doneDate))
  return { torrents: analyzed, downloads: activeDownloads(torrents) }
}

async function getCompletedTorrents(ids = undefined) {
  const result = await getRelayTorrents(ids)
  return result.torrents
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

async function linkPromotionFile(file) {
  const result = { index: file.index, name: file.name }
  try {
    await link(file._source, file._destination)
    return { ...result, state: 'promoted', message: 'Promoted successfully.' }
  } catch (error) {
    if (error.code === 'EEXIST') {
      if (await isPromotionHardLink(file._source, file._destination)) {
        return { ...result, state: 'skipped', message: 'Already promoted.' }
      }
      return { ...result, state: 'error', message: 'A different movie already uses this filename.' }
    }
    return { ...result, state: 'error', message: error.message }
  }
}

async function preparePromotionDestination() {
  await mkdir(MOVIE_DIR, { recursive: true })
  if (await realpath(MOVIE_DIR) !== MOVIE_DIR) throw new Error('The movies folder resolves to a different path.')
}

export function settleCompletedTorrentFiles(torrent, {
  inspectFile = analyzeVideoFile,
  verifyFile = verifyMediaFile,
  promoteFile = linkPromotionFile,
  prepareDestination = preparePromotionDestination,
} = {}) {
  if (!hasCompletedDownload(torrent)) return Promise.resolve({ files: [] })

  const key = `${torrent.id}:${torrent.hashString}`
  const pending = autoPromotionInFlight.get(key)
  if (pending) return pending

  const inspectFiles = async () => {
    const inspected = await Promise.all((torrent.files || []).map((file, index) => (
      inspectFile(torrent, file, index, null)
    )))
    return inspected.filter(Boolean)
  }

  // Relay and the background scan share the inspection through the final link check.
  const work = (async () => {
    const files = await inspectFiles()
    const ready = files.filter((file) => file.state === 'ready' && file.bytesCompleted >= file.size)
    if (!ready.length) return { files }

    const verifications = await Promise.all(ready.map((file) => verifyFile(file._source)))
    const eligible = ready.filter((_, index) => {
      const state = verifications[index]?.state
      return state === 'verified' || state === 'compatible'
    })
    if (!eligible.length) return { files }

    try {
      await prepareDestination()
    } catch (error) {
      return { files, error: error.message }
    }

    let firstFailure
    for (const file of eligible) {
      const result = await promoteFile(file)
      if (result.state === 'promoted') {
        plexCache = { expiresAt: 0, value: null }
        console.info(`[Reel Relay] Automatically promoted file ${result.index} from torrent ${torrent.id}.`)
      } else if (result.state === 'error' && !firstFailure) {
        firstFailure = `Torrent ${torrent.id}, file ${result.index}: ${result.message}`
      }
    }
    return { files: await inspectFiles(), error: firstFailure }
  })().finally(() => autoPromotionInFlight.delete(key))

  autoPromotionInFlight.set(key, work)
  return work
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

async function promoteSelectedFiles(torrentId, requestedIndexes) {
  const mount = await getMountState()
  if (!mount.mounted) throw Object.assign(new Error('The expected storage drive is not mounted.'), { statusCode: 409 })

  const torrents = await getCompletedTorrents([torrentId])
  if (torrents.length !== 1) throw Object.assign(new Error('Completed torrent not found.'), { statusCode: 404 })

  const requested = new Set(requestedIndexes.map(Number).filter(Number.isInteger))
  if (requested.size === 0) throw Object.assign(new Error('Select at least one video file.'), { statusCode: 400 })

  await preparePromotionDestination()
  const torrent = torrents[0]
  const byIndex = new Map(torrent.files.map((file) => [file.index, file]))
  const results = []

  for (const index of requested) {
    const file = byIndex.get(index)
    if (!file) {
      results.push({ index, state: 'error', message: 'This file is not eligible for promotion.' })
      continue
    }
    if (file.state === 'promoted') {
      results.push({ index, name: file.name, state: 'skipped', message: 'Already promoted.' })
      continue
    }
    if (file.state !== 'ready') {
      results.push({ index, name: file.name, state: 'error', message: file.message })
      continue
    }

    results.push(await linkPromotionFile(file))
  }

  const promoted = results.filter((result) => result.state === 'promoted').length
  const failed = results.filter((result) => result.state === 'error').length
  plexCache = { expiresAt: 0, value: null }
  return { torrentId, promoted, failed, results }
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
      const result = await promoteSelectedFiles(body.torrentId, body.fileIndexes)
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
