import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { RelayDownloadAction } from '../shared/api.ts'
import { config } from './config.ts'
import { httpError } from './http.ts'
import { isPathInside } from './relay-promotion.ts'
import { hasCompletedDownload } from './relay-torrents.ts'
import { transmissionRpc } from './transmission.ts'

const INCOMPLETE_FIELDS = ['hashString', 'status', 'percentDone', 'leftUntilDone', 'downloadDir'] as const
const activeActions = new Set<string>()

async function validateDeletionLocation(downloadDir: string | undefined, rpc: typeof transmissionRpc, resolvePath: typeof realpath) {
  const canonical = (directory?: string) => directory && path.isAbsolute(directory)
    ? resolvePath(directory).catch(() => null)
    : null
  const [storage, downloads, target, session] = await Promise.all([
    canonical(config.storageRoot), canonical(config.downloadDir), canonical(downloadDir), rpc('session-get'),
  ])
  if (!storage || !downloads || !target || !isPathInside(storage, downloads) || !isPathInside(downloads, target)) {
    throw httpError('Torrent data is outside the configured downloads directory. You can cancel and keep the files.', 409)
  }
  if (session['incomplete-dir-enabled'] === false) return

  const [partial, movies] = await Promise.all([canonical(session['incomplete-dir']), canonical(config.movieDir)])
  if (session['incomplete-dir-enabled'] !== true || !partial || !movies || partial === storage ||
    !isPathInside(storage, partial) || isPathInside(movies, partial) || isPathInside(partial, movies)) {
    throw httpError('Relay could not verify the partial files directory. You can cancel and keep the files.', 409)
  }
}

export async function manageRelayDownload(command: RelayDownloadAction, {
  getMount, rpc = transmissionRpc, resolvePath = realpath,
}: {
  getMount: () => Promise<{ mounted: boolean }>
  rpc?: typeof transmissionRpc
  resolvePath?: typeof realpath
}) {
  const { action } = command
  const hash = command.hashString.toLowerCase()
  const ids = [hash] as const
  if (activeActions.has(hash)) throw httpError('This download already has an action in progress.', 409)
  activeActions.add(hash)

  async function readIncompleteDownload() {
    const { torrents } = await rpc('torrent-get', { ids, fields: INCOMPLETE_FIELDS })
    const torrent = torrents.find(({ hashString }) => hashString?.toLowerCase() === hash)
    if (!torrent) throw httpError('This download is no longer in Transmission.', 404)
    const { percentDone, leftUntilDone, status } = torrent
    if (percentDone === undefined || percentDone < 0 || percentDone > 1 || leftUntilDone === undefined ||
      leftUntilDone < 0 || status === undefined || status < 0 || status > 4 || hasCompletedDownload(torrent)) {
      throw httpError('This torrent is no longer an incomplete download.', 409)
    }
    return { ...torrent, status, leftUntilDone }
  }

  try {
    const download = await readIncompleteDownload()
    const deleting = action === 'cancel' && command.deletePartialFiles
    if ((action === 'resume' || deleting) && !(await getMount()).mounted) {
      throw httpError('The expected storage drive is not mounted.', 409)
    }

    if (action === 'pause' && download.status !== 0) await rpc('torrent-stop', { ids })
    if (action === 'resume' && download.status === 0) await rpc('torrent-start', { ids })
    if (action === 'cancel') {
      if (deleting) {
        if (download.leftUntilDone === 0) throw httpError('Relay could not verify that there are partial files to delete.', 409)
        await validateDeletionLocation(download.downloadDir, rpc, resolvePath)
      }
      if (download.status !== 0) await rpc('torrent-stop', { ids })
      // Verify the download is stopped and still incomplete immediately before removing it.
      let stopped = await readIncompleteDownload()
      for (let attempt = 0; attempt < 3 && stopped.status !== 0; attempt++) {
        await delay(150)
        stopped = await readIncompleteDownload()
      }
      if (stopped.status !== 0) throw httpError('Transmission is still stopping this download. Try again in a moment.', 409)
      if (deleting && (stopped.leftUntilDone === 0 || stopped.downloadDir !== download.downloadDir)) {
        throw httpError('Relay could not verify that the partial files can be deleted. Refresh and try again.', 409)
      }
      await rpc('torrent-remove', { ids, 'delete-local-data': command.deletePartialFiles })
    }
    return { action }
  } finally {
    activeActions.delete(hash)
  }
}
