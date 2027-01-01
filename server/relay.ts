import { realpath, stat } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type {
  LibraryItem, LibraryPlaybackResponse, LibraryResponse, RadarLibraryMatchesResponse,
  RelayDownloadsResponse, RelayRemovalResponse, RelayStatusResponse, RelayTorrentsResponse,
} from '../shared/api.ts'
import { config } from './config.ts'
import { getCpuTemperatureCelsius } from './cpu-temperature.ts'
import { findStorageMount, getStorageFreeBytes } from './storage.ts'
import { errorStatus, httpError, readJsonBody, sendJson, verifyMutationRequest } from './http.ts'
import { verifyMediaFile } from './media-verification.ts'
import { findMovieSearchMatches, MOVIE_DIR } from './movie-library.ts'
import { resolvePlaybackDestination } from './playback-devices.ts'
import { getPlexState, invalidatePlexCache } from './plex-library.ts'
import type { PlexMediaVersion } from './plex-library.ts'
import { fetchPlexPoster, getPlexPlaybackCounts, playInPlex, plexWebMovieUrl } from './plex-playback.ts'
import { manageRelayDownload } from './relay-download-actions.ts'
import {
  analyzeVideoFile, isPathInside, MIN_VIDEO_SIZE, promoteSelectedFiles, settleCompletedTorrentFiles as settleTorrentFiles,
} from './relay-promotion.ts'
import { getRelayDownloads, publicPlexState, publicTorrent, readRelayTorrents } from './relay-torrents.ts'
import { libraryPlaySchema, relayDownloadActionSchema, relayPromoteSchema, relayRemoveSchema, torrentHashSchema } from './schemas/http.ts'
import type { TransmissionTorrent } from './schemas/transmission.ts'
import { getTransmissionState, getTransmissionTransferTotals, transmissionRpc } from './transmission.ts'
import { TRANSMISSION_ACTIVITY_FIELDS } from './transmission-diagnostics.ts'

export { indexPlexMedia } from './plex-library.ts'
export { isPromotionHardLink } from './relay-promotion.ts'
export { evaluateRemovalClearance, getRelayDownloads, mapActiveDownload } from './relay-torrents.ts'
export { transmissionRpc } from './transmission.ts'

const { storageRoot: STORAGE_ROOT, storageUuid: EXPECTED_UUID, downloadDir: TORRENT_BASE } = config
const CSRF_TOKEN = randomBytes(24).toString('base64url')
const AUTO_PROMOTE_INTERVAL_MS = 15_000
const TRANSMISSION_SEEDING = 6
const LIBRARY_FIELDS = ['hashString', 'name', 'percentDone', 'downloadDir', 'files', 'fileStats', 'status', 'addedDate', 'doneDate'] as const
const RELAY_BODY_LIMIT = 64 * 1024
const POSTER_WINDOW_MS = 5 * 60_000

type RelayReadOptions = Partial<Parameters<typeof readRelayTorrents>[1]>
type LibraryPlaybackItem = Omit<LibraryItem, 'verification'> & { media: PlexMediaVersion | null }
type PlayablePlexMedia = PlexMediaVersion & { ratingKey: string; offset: number }
type LibraryReadOptions = {
  hash?: string
  fileIndex?: number
  rpc?: typeof transmissionRpc<'torrent-get'>
  getPlex?: typeof getPlexState
  inspectFile?: typeof analyzeVideoFile
  verifyFile?: typeof verifyMediaFile
}

let libraryPosters = { expiresAt: 0, paths: new Map<string, string>() }

async function getMountState() {
  const { uuid, source } = await findStorageMount(STORAGE_ROOT)
  return { mounted: Boolean(EXPECTED_UUID && uuid === EXPECTED_UUID), uuid, source, expectedUuid: EXPECTED_UUID || null }
}

export function getRelayTorrents(ids?: readonly (number | string)[], {
  rpc,
  settleFiles = settleCompletedTorrentFiles,
  getPlex = getPlexState,
}: RelayReadOptions = {}) {
  return readRelayTorrents(ids, { rpc, settleFiles, getPlex })
}

function isSeedingDownload(torrent: TransmissionTorrent) {
  return torrent.status === TRANSMISSION_SEEDING && Number(torrent.percentDone) >= 1 && torrentHashSchema.safeParse(torrent.hashString).success
}

export async function getLibraryItems({
  hash, fileIndex, rpc = transmissionRpc<'torrent-get'>, getPlex = getPlexState,
  inspectFile = analyzeVideoFile, verifyFile = verifyMediaFile,
}: LibraryReadOptions = {}) {
  const [{ torrents = [] }, plex] = await Promise.all([
    rpc('torrent-get', { fields: LIBRARY_FIELDS, ...(hash ? { ids: [hash] } : {}) }),
    getPlex({ force: Boolean(hash) }),
  ])
  const seeding = torrents.filter((torrent) => isSeedingDownload(torrent) && (!hash || torrent.hashString === hash))
  seeding.sort((a, b) => Number(b.doneDate || b.addedDate) - Number(a.doneDate || a.addedDate))
  const posterPaths = new Map<string, string>()

  const groups = await Promise.all(seeding.map((torrent) => Promise.all(
    (torrent.files || []).map(async (file, index): Promise<LibraryItem | LibraryPlaybackItem | null> => {
      if ((fileIndex !== undefined && index !== fileIndex) || !(file.bytesCompleted >= file.length)) return null
      const video = await inspectFile(torrent, file, index, plex)
      if (!video?._source) return null

      const media = video.state === 'promoted' ? plex.indexedPaths.get(video._destination) ?? null : null
      let playStatus: LibraryItem['playStatus'] = 'ready'
      if (video.state !== 'promoted') playStatus = 'unpromoted'
      else if (!plex.online) playStatus = 'offline'
      else if (!media?.ratingKey) playStatus = 'indexing'
      else if (media.offset === null) playStatus = 'multipart'

      const item: Omit<LibraryItem, 'verification'> = {
        id: `${torrent.hashString}:${index}`,
        title: media?.title || (torrent.files?.length === 1 && torrent.name) || path.parse(video.name).name,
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
  return { items: groups.flat().filter((item) => item !== null), plexOnline: plex.online, posterPaths }
}

async function handleLibraryPoster(response: ServerResponse, key: string) {
  const posterPath = libraryPosters.expiresAt > Date.now() ? libraryPosters.paths.get(key) : null
  if (!posterPath) return sendJson(response, 404, { error: 'Poster not found.' })

  let image
  try {
    image = await fetchPlexPoster(posterPath)
  } catch (error) {
    return sendJson(response, errorStatus(error, 502), { error: 'Plex poster is unavailable.' })
  }
  response.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': image.length,
    'Cache-Control': 'private, max-age=3600',
  })
  response.end(image)
}

function moviePlaybackId(filePath: string) {
  return `movie:${createHash('sha256').update(filePath).digest('hex').slice(0, 24)}`
}

export async function getRadarLibraryMatches(
  query: string, { movieDir = MOVIE_DIR, readDirectory }: Parameters<typeof findMovieSearchMatches>[1] = {},
): Promise<RadarLibraryMatchesResponse> {
  const files = await findMovieSearchMatches(query, { movieDir, readDirectory })
  const names = new Set<string>()
  const duplicateNames = new Set<string>()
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

function isPlayablePlexMedia(media: PlexMediaVersion | null): media is PlayablePlexMedia {
  return Boolean(media?.ratingKey && media.offset !== null)
}

export async function resolveRadarMoviePlayback(id: string, { getPlex = getPlexState, movieDir = MOVIE_DIR } = {}) {
  const plex = await getPlex({ force: true })
  if (!plex.online) throw Object.assign(new Error('Plex is unavailable.'), { statusCode: 503 })

  for (const [filePath, media] of plex.indexedPaths) {
    if (!isPathInside(movieDir, filePath) || moviePlaybackId(filePath) !== id) continue
    if (!isPlayablePlexMedia(media)) break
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

async function handleLibraryPlay(request: IncomingMessage, response: ServerResponse) {
  verifyMutationRequest(request, CSRF_TOKEN, 'Refresh the page and try again.')
  const body = libraryPlaySchema.safeParse(await readJsonBody(request, RELAY_BODY_LIMIT))
  if (!body.success) {
    const message = body.error.issues.every(({ path }) => path[0] === 'tvId')
      ? 'Select a configured TV.' : 'Select a valid library item.'
    return sendJson(response, 400, { error: message })
  }
  const { id: item, tvId } = body.data
  if (!(await getMountState()).mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
  const destination = await resolvePlaybackDestination(request.socket.remoteAddress, { tvId })

  let media: PlayablePlexMedia
  if (item.kind === 'movie') {
    media = await resolveRadarMoviePlayback(item.id)
  } else {
    const { items: [download] } = await getLibraryItems({ hash: item.hash, fileIndex: item.fileIndex })
    if (!download) return sendJson(response, 404, { error: 'This download is no longer seeding.' })
    if (!('media' in download) || download.playStatus !== 'ready' || !isPlayablePlexMedia(download.media)) {
      return sendJson(response, 409, { error: 'This file is not ready in Plex. Refresh Reel Library and try again.' })
    }
    media = download.media
  }

  if (destination.tv) return sendJson(response, 200, await playInPlex(media, destination.tv))
  return sendJson(response, 200, {
    status: 'choose-destination', browserUrl: await plexWebMovieUrl(media), tvs: destination.tvs,
  } satisfies LibraryPlaybackResponse)
}

export function settleCompletedTorrentFiles(
  torrent: TransmissionTorrent, options?: Omit<Parameters<typeof settleTorrentFiles>[1], 'invalidatePlexCache'>,
) {
  return settleTorrentFiles(torrent, { ...options, invalidatePlexCache })
}

export function startAutoPromotion() {
  let lastError: string | null = null

  async function scan() {
    try {
      if (!(await getMountState()).mounted) return
      const { torrents = [] } = await transmissionRpc('torrent-get', {
        fields: [
          ...TRANSMISSION_ACTIVITY_FIELDS, 'hashString', 'percentDone', 'leftUntilDone',
          'downloadDir', 'files', 'fileStats', 'doneDate',
        ],
      })
      torrents.sort((first, second) => Number(second.doneDate) - Number(first.doneDate))

      let firstFailure
      for (const torrent of torrents) {
        const { error } = await settleCompletedTorrentFiles(torrent)
        firstFailure ||= error
      }
      if (firstFailure) throw new Error(firstFailure)
      lastError = null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (lastError !== message) console.warn(`[Reel Relay] Auto-promotion: ${message}`)
      lastError = message
    } finally {
      setTimeout(scan, AUTO_PROMOTE_INTERVAL_MS).unref()
    }
  }

  void scan()
}

const INVALID_HASH = 'A valid torrent hash is required. Refresh Relay and try again.'

export async function removeTorrentAndData(
  hashString: unknown, { rpc = transmissionRpc, getMount = getMountState } = {},
): Promise<RelayRemovalResponse> {
  const parsed = torrentHashSchema.safeParse(hashString)
  if (!parsed.success) {
    throw httpError(INVALID_HASH, 400)
  }
  const hash = parsed.data.toLowerCase()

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

export async function handleRelayApi(request: IncomingMessage, response: ServerResponse, url: URL) {
  try {
    if (request.method === 'GET' && url.pathname === '/api/library') {
      if (!(await getMountState()).mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
      const { items, plexOnline, posterPaths } = await getLibraryItems()
      libraryPosters = { expiresAt: Date.now() + POSTER_WINDOW_MS, paths: posterPaths }
      return sendJson(response, 200, {
        items: items.filter((item) => 'verification' in item), plexOnline, csrfToken: CSRF_TOKEN,
      } satisfies LibraryResponse)
    }

    const poster = /^\/api\/library\/posters\/([a-f0-9]{24})$/.exec(url.pathname)
    if (request.method === 'GET' && poster) return await handleLibraryPoster(response, poster[1])

    if (request.method === 'POST' && url.pathname === '/api/library/play') {
      return await handleLibraryPlay(request, response)
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/status') {
      const includeDiagnostics = url.searchParams.get('include') === 'diagnostics'
      const mountState = getMountState()
      const [storage, transmission, plex, transferTotals, plexPlayback, mediaFreeBytes, cpuTemperatureCelsius] = await Promise.all([
        mountState, getTransmissionState(), getPlexState(),
        includeDiagnostics ? getTransmissionTransferTotals() : null,
        includeDiagnostics ? getPlexPlaybackCounts() : null,
        includeDiagnostics ? mountState.then(({ mounted }) => mounted ? getStorageFreeBytes(STORAGE_ROOT) : null) : null,
        includeDiagnostics ? getCpuTemperatureCelsius() : null,
      ])
      return sendJson(response, 200, {
        app: 'Reel Relay',
        storage,
        transmission,
        ...(includeDiagnostics ? { diagnostics: { transferTotals, plexPlayback, mediaFreeBytes, cpuTemperatureCelsius } } : {}),
        plex: publicPlexState(plex),
        csrfToken: CSRF_TOKEN,
        minimumVideoSize: MIN_VIDEO_SIZE,
      } satisfies RelayStatusResponse)
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/downloads') {
      const downloads = await getRelayDownloads()
      return sendJson(response, 200, { downloads, refreshedAt: new Date().toISOString() } satisfies RelayDownloadsResponse)
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/downloads/action') {
      verifyMutationRequest(request, CSRF_TOKEN, 'Refresh the page and try again.')
      const body = relayDownloadActionSchema.safeParse(await readJsonBody(request, RELAY_BODY_LIMIT))
      if (!body.success) return sendJson(response, 400, { error: 'A valid download action is required.' })
      return sendJson(response, 200, await manageRelayDownload(body.data, { getMount: getMountState }))
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/torrents') {
      const storage = await getMountState()
      if (!storage.mounted) return sendJson(response, 409, { error: 'The expected storage drive is not mounted.' })
      const { torrents, downloads } = await getRelayTorrents()
      return sendJson(response, 200, {
        torrents: torrents.map(publicTorrent),
        downloads,
        refreshedAt: new Date().toISOString(),
      } satisfies RelayTorrentsResponse)
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/promote') {
      verifyMutationRequest(request, CSRF_TOKEN, 'Refresh the page and try again.')
      const body = relayPromoteSchema.safeParse(await readJsonBody(request, RELAY_BODY_LIMIT))
      if (!body.success) {
        const invalidSelection = body.error.issues.some(({ path, code }) => (
          path[0] === 'fileIndexes' && (path.length > 1 || code === 'too_small')
        ))
        return sendJson(response, 400, {
          error: invalidSelection ? 'Select at least one video file.' : 'torrentId and fileIndexes are required.',
        })
      }
      const result = await promoteSelectedFiles(body.data.torrentId, body.data.fileIndexes, {
        getMount: getMountState, getTorrents: getRelayTorrents, invalidatePlexCache,
      })
      return sendJson(response, result.failed ? 207 : 200, result)
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/remove') {
      verifyMutationRequest(request, CSRF_TOKEN, 'Refresh the page and try again.')
      const body = relayRemoveSchema.safeParse(await readJsonBody(request, RELAY_BODY_LIMIT))
      if (!body.success) return sendJson(response, 400, { error: INVALID_HASH })
      const result = await removeTorrentAndData(body.data.hashString)
      return sendJson(response, 200, result)
    }

    return sendJson(response, 404, { error: 'Relay endpoint not found.' })
  } catch (error) {
    const statusCode = errorStatus(error, 500)
    if (statusCode >= 500) console.error(`[${new Date().toISOString()}]`, error)
    return sendJson(response, statusCode, { error: (error instanceof Error && error.message) || 'Unexpected server error.' })
  }
}
