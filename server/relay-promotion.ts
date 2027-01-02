import type { Stats } from 'node:fs'
import { link, lstat, mkdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { PromotionResult, RelayPromotionResponse } from '../shared/api.ts'
import { config } from './config.ts'
import { httpError } from './http.ts'
import { verifyMediaFile } from './media-verification.ts'
import type { MediaVerification } from './media-verification.ts'
import { MOVIE_DIR } from './movie-library.ts'
import { hasCompletedDownload, plexFileState } from './relay-torrents.ts'
import type { InspectedFile, PlexIndex } from './relay-torrents.ts'
import type { TransmissionTorrent } from './schemas/transmission.ts'
import { transmissionRpc } from './transmission.ts'

export const MIN_VIDEO_SIZE = 300 * 1024 * 1024
const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.avi'])
const TORRENT_BASE = config.downloadDir
const PROMOTION_FIELDS = ['id', 'hashString', 'percentDone', 'leftUntilDone', 'downloadDir', 'files', 'fileStats'] as const

type TorrentFile = NonNullable<TransmissionTorrent['files']>[number]
type LinkableFile = Extract<InspectedFile, { _source: string }>
type SettledFiles = { files: InspectedFile[]; error?: string }

type SettleOptions = {
  inspectFile?: typeof analyzeVideoFile
  verifyFile?: (filePath: string) => Promise<Pick<MediaVerification, 'state'>>
  promoteFile?: typeof linkPromotionFile
  prepareDestination?: typeof preparePromotionDestination
  invalidatePlexCache: () => void
}

type ManualPromotionOptions = {
  getMount: () => Promise<{ mounted: boolean }>
  rpc?: typeof transmissionRpc<'torrent-get'>
  invalidatePlexCache: () => void
}

let torrentBaseReal: string | undefined
const autoPromotionInFlight = new Map<string, Promise<SettledFiles>>()

async function getTorrentBaseReal() {
  if (!torrentBaseReal) torrentBaseReal = await realpath(TORRENT_BASE)
  return torrentBaseReal
}

export function isPathInside(parent: string, child: string) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export async function isPromotionHardLink(source: string, destination: string, destinationStat?: Stats) {
  try {
    const [sourceStat, targetStat] = await Promise.all([lstat(source), destinationStat ?? lstat(destination)])
    return sourceStat.isFile() && targetStat.isFile() && source !== destination
      && sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino
      && (await realpath(destination)) === destination
  } catch {
    return false
  }
}

export async function analyzeVideoFile(
  torrent: TransmissionTorrent, file: TorrentFile, index: number, plex: PlexIndex | null,
): Promise<InspectedFile | null> {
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
    message: 'Ready to promote',
    plexState: 'not-linked' as const,
  }

  let source
  try {
    if (torrent.downloadDir === undefined) throw new Error('Torrent download directory is missing.')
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
    return { ...publicFile, state: 'ready', _source: source, _destination: destination }
  }
}

async function linkPromotionFile(file: LinkableFile): Promise<PromotionResult> {
  const result = { index: file.index, name: file.name }
  try {
    await link(file._source, file._destination)
    return { ...result, state: 'promoted', message: 'Promoted successfully.' }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      if (await isPromotionHardLink(file._source, file._destination)) {
        return { ...result, state: 'skipped', message: 'Already promoted.' }
      }
      return { ...result, state: 'error', message: 'A different movie already uses this filename.' }
    }
    return { ...result, state: 'error', message: error instanceof Error ? error.message : String(error) }
  }
}

async function preparePromotionDestination() {
  await mkdir(MOVIE_DIR, { recursive: true })
  if (await realpath(MOVIE_DIR) !== MOVIE_DIR) throw new Error('The movies folder resolves to a different path.')
}

export function settleCompletedTorrentFiles(torrent: TransmissionTorrent, {
  inspectFile = analyzeVideoFile,
  verifyFile = verifyMediaFile,
  promoteFile = linkPromotionFile,
  prepareDestination = preparePromotionDestination,
  invalidatePlexCache,
}: SettleOptions): Promise<SettledFiles> {
  if (!hasCompletedDownload(torrent)) return Promise.resolve({ files: [] })

  const key = `${torrent.id}:${torrent.hashString}`
  const pending = autoPromotionInFlight.get(key)
  if (pending) return pending

  const inspectFiles = async () => {
    const inspected = await Promise.all((torrent.files || []).map((file, index) => (
      inspectFile(torrent, file, index, null)
    )))
    return inspected.filter((file): file is InspectedFile => Boolean(file))
  }

  // Relay and the background scan share the inspection through the final link check.
  const work = (async () => {
    const files = await inspectFiles()
    const ready = files.filter((file): file is LinkableFile => file.state === 'ready' && file.bytesCompleted >= file.size)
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
      return { files, error: error instanceof Error ? error.message : String(error) }
    }

    let firstFailure
    for (const file of eligible) {
      const result = await promoteFile(file)
      if (result.state === 'promoted') {
        invalidatePlexCache()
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

export async function promoteSelectedFiles(hashString: string, requestedIndexes: readonly number[], {
  getMount, rpc = transmissionRpc<'torrent-get'>, invalidatePlexCache,
}: ManualPromotionOptions): Promise<RelayPromotionResponse> {
  const mount = await getMount()
  if (!mount.mounted) throw httpError('The expected storage drive is not mounted.', 409)

  const hash = hashString.toLowerCase()
  const { torrents } = await rpc('torrent-get', { ids: [hash], fields: PROMOTION_FIELDS })
  const torrent = torrents.find((candidate) => candidate.hashString?.toLowerCase() === hash)
  if (!torrent || !hasCompletedDownload(torrent)) {
    throw httpError('Completed torrent not found. Refresh Relay and try again.', 404)
  }

  const requested = new Set(requestedIndexes)
  if (requested.size === 0) throw httpError('Select at least one video file.', 400)

  // Check the entire selection before creating links. Manual promotion only inspects the requested files.
  const files = await Promise.all([...requested].map(async (index) => {
    const file = torrent.files?.[index]
    const selected = file && await analyzeVideoFile(torrent, file, index, null)
    if (!selected || (selected.state !== 'ready' && selected.state !== 'promoted') || selected.bytesCompleted < selected.size) {
      throw httpError('A selected file is no longer available to promote. Refresh Relay and select the files again.', 409)
    }
    return selected
  }))

  await preparePromotionDestination()
  const results: PromotionResult[] = []
  for (const file of files) {
    if (file.state === 'promoted') {
      results.push({ index: file.index, name: file.name, state: 'skipped', message: 'Already promoted.' })
    } else {
      results.push(await linkPromotionFile(file))
    }
  }

  const promoted = results.filter((result) => result.state === 'promoted').length
  const failed = results.filter((result) => result.state === 'error').length
  invalidatePlexCache()
  return { torrentId: torrent.id, promoted, failed, results }
}
