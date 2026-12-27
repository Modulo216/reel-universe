import { transmissionRpc } from './transmission.ts'
import { findMovieLibraryMatches } from './movie-library.ts'
import { config } from './config.ts'

const MAX_TORRENT_BYTES = 10 * 1024 * 1024
const ALLOWED_HOSTS = new Set(['iptorrents.com', 'www.iptorrents.com'])

type RadarSource = { title: string; sourceUrl: string }

function httpError(message: string, statusCode: number) {
  return Object.assign(new Error(message), { statusCode })
}

export async function downloadTorrentMetainfo(sourceUrl: string, { fetchImpl = fetch } = {}) {
  let url
  try {
    url = new URL(sourceUrl)
  } catch {
    throw httpError('This release no longer has a valid download source.', 400)
  }

  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) {
    throw httpError('The torrent source is not an approved IPTorrents URL.', 400)
  }

  let response
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: 'application/x-bittorrent, application/octet-stream;q=0.9',
        'User-Agent': 'ReelUniverse/2.1 (private LAN torrent handoff)',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw httpError('IPTorrents did not provide the torrent file.', 502)
  }

  if (!response.ok) {
    throw httpError(`IPTorrents returned HTTP ${response.status} for this torrent.`, 502)
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (!buffer.length || buffer.length > MAX_TORRENT_BYTES || buffer[0] !== 0x64 || buffer.at(-1) !== 0x65) {
    throw httpError('IPTorrents returned an invalid torrent file.', 502)
  }

  return buffer.toString('base64')
}

export async function addRadarTorrent(source: RadarSource, {
  allowLibraryDuplicate = false,
  findMatches = findMovieLibraryMatches,
  fetchImpl = fetch,
  rpc = transmissionRpc<'torrent-add'>,
} = {}) {
  if (!allowLibraryDuplicate) {
    let matches
    try {
      matches = await findMatches(source.title)
    } catch {
      throw httpError('The movies folder could not be checked. Make sure the storage drive is available and try again.', 503)
    }
    if (matches.length) return { status: 'library-match' as const, matches }
  }

  const metainfo = await downloadTorrentMetainfo(source.sourceUrl, { fetchImpl })
  const result = await rpc('torrent-add', {
    metainfo,
    'download-dir': config.downloadDir,
    paused: false,
  })

  const added = result['torrent-added']
  const duplicate = result['torrent-duplicate']
  const torrent = added || duplicate
  if (!torrent) throw httpError('Transmission did not confirm the torrent handoff.', 502)

  return {
    status: added ? 'added' as const : 'duplicate' as const,
    torrent: {
      id: torrent.id,
      name: torrent.name || source.title,
      hashString: torrent.hashString || null,
    },
  }
}
