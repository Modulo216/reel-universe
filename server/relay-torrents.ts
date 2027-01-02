import path from 'node:path'
import type { PlexStatus, RelayDownload, RelayFile, RelayTorrent } from '../shared/api.ts'
import { config } from './config.ts'
import type { TransmissionTorrent } from './schemas/transmission.ts'
import { transmissionRpc } from './transmission.ts'
import { TRANSMISSION_ACTIVITY_FIELDS } from './transmission-diagnostics.ts'

const RELAY_DOWNLOAD_FIELDS = [
  ...TRANSMISSION_ACTIVITY_FIELDS, 'hashString', 'name', 'percentDone', 'totalSize', 'eta', 'leftUntilDone',
  'isStalled', 'error', 'errorString', 'addedDate', 'activityDate',
] as const

type PromotionState = RelayTorrent['promotionState']

export type PlexIndex = { online: false } | { online: true; indexedPaths: ReadonlyMap<string, unknown> }

type VideoFileDetails = Omit<RelayFile, 'state'> & { destination: string }

export type InspectedFile = VideoFileDetails & (
  | { state: 'ready' | 'promoted' | 'conflict'; _source: string; _destination: string }
  | { state: 'missing' | 'invalid'; _source?: never; _destination?: never }
)

type RelayTorrentOptions = {
  rpc?: typeof transmissionRpc<'torrent-get'>
  settleFiles: (torrent: TransmissionTorrent) => Promise<{ files: InspectedFile[] }>
  getPlex: () => Promise<PlexIndex>
}

function configuredThreshold(value: unknown, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

const REEL_CLEAR_SEED_DAYS = config.clearSeedDays
const REEL_CLEAR_RATIO = config.clearRatio

export function evaluateRemovalClearance(
  torrent: Pick<TransmissionTorrent, 'secondsSeeding' | 'uploadRatio'>,
  promotionState: PromotionState,
  {
    seedDays = REEL_CLEAR_SEED_DAYS,
    ratio = REEL_CLEAR_RATIO,
  } = {},
): RelayTorrent['removalClearance'] {
  const seedSecondsThreshold = configuredThreshold(seedDays, REEL_CLEAR_SEED_DAYS) * 86_400
  const ratioThreshold = configuredThreshold(ratio, REEL_CLEAR_RATIO)
  const seedTimeMet = Math.max(0, Number(torrent?.secondsSeeding) || 0) >= seedSecondsThreshold
  const ratioMet = Math.max(0, Number(torrent?.uploadRatio) || 0) >= ratioThreshold
  const eligible = promotionState === 'promoted' && (seedTimeMet || ratioMet)

  const reason = eligible ? (seedTimeMet && ratioMet ? 'both' : (seedTimeMet ? 'seed-time' : 'ratio')) : null
  return {
    eligible,
    seedTimeMet,
    ratioMet,
    reason,
  }
}

export function publicPlexState(plex: PlexStatus): PlexStatus {
  return {
    configured: plex.configured,
    online: plex.online,
    libraryTitle: plex.libraryTitle,
    scanning: plex.scanning,
    error: plex.error,
  }
}

export function plexFileState(destination: string, plex: PlexIndex | null): InspectedFile['plexState'] {
  if (!plex?.online) return 'unavailable'
  return plex.indexedPaths.has(path.resolve(destination)) ? 'indexed' : 'pending'
}

function analyzeTorrent(torrent: TransmissionTorrent, inspected: InspectedFile[], plex: PlexIndex) {
  const files = inspected.map((file) => (file.state === 'promoted'
    ? { ...file, plexState: plexFileState(file.destination, plex) }
    : file))
  const promotedCount = files.filter((file) => file.state === 'promoted').length
  const plexIndexedCount = files.filter((file) => file.plexState === 'indexed').length
  const readyCount = files.filter((file) => file.state === 'ready').length
  const conflictCount = files.filter((file) => file.state === 'conflict').length

  let promotionState: PromotionState = 'ready'
  if (files.length === 0) promotionState = 'empty'
  else if (promotedCount === files.length) promotionState = 'promoted'
  else if (promotedCount > 0) promotionState = 'partial'
  else if (readyCount === 0 && conflictCount > 0) promotionState = 'blocked'

  const removalClearance = evaluateRemovalClearance(torrent, promotionState)
  const plexSyncState: RelayTorrent['plexSyncState'] = promotedCount === 0
    ? 'not-linked' : (plexIndexedCount === promotedCount ? 'indexed' : 'pending')

  return {
    id: torrent.id,
    hashString: torrent.hashString?.toLowerCase(),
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
    plexSyncState,
    readyCount,
    conflictCount,
    files,
  }
}

function publicFile(file: InspectedFile): RelayFile {
  const { index, name, relativePath, size, bytesCompleted, state, message, plexState } = file
  return { index, name, relativePath, size, bytesCompleted, state, message, plexState }
}

export function publicTorrent(torrent: ReturnType<typeof analyzeTorrent>): RelayTorrent {
  const { downloadDir, files, ...summary } = torrent
  return { ...summary, files: files.map(publicFile) }
}

export function mapActiveDownload(torrent: TransmissionTorrent): RelayDownload {
  const percentDone = Math.min(1, Math.max(0, Number(torrent?.percentDone) || 0))
  const totalSize = Math.max(0, Number(torrent?.totalSize) || 0)
  const reportedRemaining = Number(torrent?.leftUntilDone)
  const remainingSize = Number.isFinite(reportedRemaining) && reportedRemaining >= 0
    ? Math.min(totalSize || reportedRemaining, reportedRemaining)
    : Math.max(0, Math.round(totalSize * (1 - percentDone)))
  const eta = Number(torrent?.eta)

  return {
    id: torrent.id,
    hashString: torrent.hashString?.toLowerCase(),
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

export function hasCompletedDownload(torrent: TransmissionTorrent) {
  return Number(torrent.percentDone) >= 1 && !(Number(torrent.leftUntilDone) > 0)
}

function activeDownloads(torrents: TransmissionTorrent[]) {
  const downloadRank: Partial<Record<number, number>> = { 4: 0, 3: 1, 2: 2, 1: 3, 0: 4 }
  return torrents.filter((torrent) => !hasCompletedDownload(torrent)).map(mapActiveDownload).sort((first, second) => (
    (downloadRank[first.status] ?? 5) - (downloadRank[second.status] ?? 5)
    || second.rateDownload - first.rateDownload
    || second.addedDate - first.addedDate
  ))
}

export async function getRelayDownloads({ rpc = transmissionRpc<'torrent-get'> } = {}) {
  const { torrents = [] } = await rpc('torrent-get', { fields: RELAY_DOWNLOAD_FIELDS })
  return activeDownloads(torrents)
}

export async function readRelayTorrents(ids: readonly (number | string)[] | undefined, {
  rpc = transmissionRpc<'torrent-get'>,
  settleFiles,
  getPlex,
}: RelayTorrentOptions) {
  const fields = [
    ...RELAY_DOWNLOAD_FIELDS,
    'downloadDir',
    'files',
    'fileStats',
    'doneDate',
    'secondsSeeding',
    'uploadRatio',
    'uploadedEver',
    'rateUpload',
  ] as const
  const args = { fields, ...(ids ? { ids } : {}) }
  const { torrents = [] } = await rpc('torrent-get', args)
  const completed = torrents.filter(hasCompletedDownload).sort((first, second) => Number(second.doneDate) - Number(first.doneDate))
  const settled = await Promise.all(completed.map((torrent) => settleFiles(torrent)))
  const plex = await getPlex()
  const analyzed = completed.map((torrent, index) => analyzeTorrent(torrent, settled[index].files, plex))

  const rank = { ready: 0, partial: 1, blocked: 2, empty: 3, promoted: 4 }
  analyzed.sort((first, second) => (rank[first.promotionState] - rank[second.promotionState]) || (Number(second.doneDate) - Number(first.doneDate)))
  return { torrents: analyzed, downloads: activeDownloads(torrents) }
}
