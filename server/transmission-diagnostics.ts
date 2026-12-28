import { readFile } from 'node:fs/promises'

export const TRANSMISSION_ACTIVITY_FIELDS = ['id', 'status', 'rateDownload', 'peersConnected', 'peersSendingToUs'] as const
const SECTOR_BYTES = 512
const DOWNLOADING = 4

export type TorrentActivity = Record<(typeof TRANSMISSION_ACTIVITY_FIELDS)[number], number>

type StorageIoSample = {
  atMs: number
  device: string
  deviceId: string
  reads: number
  readSectors: number
  readMs: number
  writes: number
  writeSectors: number
  writeMs: number
  requestsInFlight: number
  busyMs: number
}

type StorageIoOptions = {
  read?: (path: string, encoding: 'utf8') => Promise<string>
  now?: () => number
}

export function summarizeTorrentActivity(torrents: readonly TorrentActivity[]) {
  return {
    sampledAtMs: Date.now(),
    downloadBytesPerSecond: torrents.reduce((total, torrent) => total + torrent.rateDownload, 0),
    peerConnections: torrents.reduce((total, torrent) => total + torrent.peersConnected, 0),
    sendingPeers: torrents.reduce((total, torrent) => total + torrent.peersSendingToUs, 0),
    activeDownloads: torrents
      .filter((torrent) => torrent.status === DOWNLOADING || torrent.rateDownload > 0)
      .map(({ id, rateDownload, peersConnected, peersSendingToUs }) => ({
        id,
        downloadBytesPerSecond: rateDownload,
        peerConnections: peersConnected,
        sendingPeers: peersSendingToUs,
      })),
  }
}

export async function sampleStorageIo(
  mountPath: string,
  { read = readFile, now = () => performance.now() }: StorageIoOptions = {},
): Promise<StorageIoSample | null> {
  try {
    const [mounts, disks] = await Promise.all([
      read('/proc/self/mountinfo', 'utf8'),
      read('/proc/diskstats', 'utf8'),
    ])
    const mount = mounts.split('\n').map((line) => line.split(' ')).findLast((fields) => fields[4] === mountPath)
    if (!mount) return null

    const deviceId = mount[2]
    const entry = disks.split('\n').map((line) => line.trim().split(/\s+/)).find(([major, minor]) => (
      `${major}:${minor}` === deviceId
    ))
    if (!entry || entry.length < 14) return null

    // /proc/diskstats reports 512-byte sectors and cumulative I/O times in milliseconds.
    const [reads, , readSectors, readMs, writes, , writeSectors, writeMs, requestsInFlight, busyMs] = entry.slice(3).map(Number)
    return {
      atMs: now(),
      device: entry[2],
      deviceId,
      reads,
      readSectors,
      readMs,
      writes,
      writeSectors,
      writeMs,
      requestsInFlight,
      busyMs,
    }
  } catch {
    return null
  }
}

export function describeStorageIo(before: StorageIoSample | null, after: StorageIoSample | null) {
  if (!before || !after || before.deviceId !== after.deviceId) return null
  const intervalMs = after.atMs - before.atMs
  if (intervalMs <= 0) return null

  const reads = after.reads - before.reads
  const writes = after.writes - before.writes
  const readSectors = after.readSectors - before.readSectors
  const writeSectors = after.writeSectors - before.writeSectors
  const readMs = after.readMs - before.readMs
  const writeMs = after.writeMs - before.writeMs
  const busyMs = after.busyMs - before.busyMs
  if ([reads, writes, readSectors, writeSectors, readMs, writeMs, busyMs].some((delta) => !Number.isFinite(delta) || delta < 0)) return null

  return {
    device: after.device,
    intervalMs: Math.round(intervalMs),
    readBytesPerSecond: Math.round(readSectors * SECTOR_BYTES * 1_000 / intervalMs),
    writeBytesPerSecond: Math.round(writeSectors * SECTOR_BYTES * 1_000 / intervalMs),
    readAwaitMs: reads ? Math.round(readMs / reads) : null,
    writeAwaitMs: writes ? Math.round(writeMs / writes) : null,
    busyPercent: Math.min(100, Math.round(busyMs * 100 / intervalMs)),
    requestsInFlight: after.requestsInFlight,
  }
}
