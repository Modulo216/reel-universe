import { config } from './config.ts'
import { transmissionEnvelopeSchema, transmissionResultSchemas } from './schemas/transmission.ts'
import type { TransmissionMethod, TransmissionResult, TransmissionTorrent } from './schemas/transmission.ts'
import {
  describeStorageIo, sampleStorageIo, summarizeTorrentActivity, TRANSMISSION_ACTIVITY_FIELDS,
} from './transmission-diagnostics.ts'
import type { TorrentActivity } from './transmission-diagnostics.ts'

type RpcArgs = {
  'session-get': [args?: undefined]
  'session-stats': [args?: undefined]
  'torrent-get': [args: { fields: readonly (keyof TransmissionTorrent)[]; ids?: readonly (number | string)[] }]
  'torrent-add': [args: { metainfo: string; 'download-dir': string; paused: boolean }]
  'torrent-start': [args: { ids: readonly [string, ...string[]] }]
  'torrent-stop': [args: { ids: readonly [string, ...string[]] }]
  'torrent-remove': [args: { ids: readonly [string, ...string[]]; 'delete-local-data': boolean }]
}

const { storageRoot, transmissionRpcUrl } = config
let sessionId = ''
let lastTorrentActivity: ReturnType<typeof summarizeTorrentActivity> | null = null

function hasActivityFields(torrent: TransmissionTorrent): torrent is TransmissionTorrent & TorrentActivity {
  return TRANSMISSION_ACTIVITY_FIELDS.every((field) => Number.isFinite(torrent[field]))
}

async function logTransmissionTimeout(
  method: TransmissionMethod, startedAt: number, storageBefore: ReturnType<typeof sampleStorageIo>,
) {
  const at = new Date()
  const elapsedMs = Math.round(performance.now() - startedAt)
  const last = lastTorrentActivity
  const [before, after] = await Promise.all([storageBefore, sampleStorageIo(storageRoot)])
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

export async function transmissionRpc<Method extends TransmissionMethod>(
  method: Method, ...[args]: RpcArgs[NoInfer<Method>]
): Promise<TransmissionResult<Method>> {
  const startedAt = performance.now()
  const storageBefore = sampleStorageIo(storageRoot)
  let signal: AbortSignal | undefined
  const request = () => {
    signal = AbortSignal.timeout(7_000)
    return fetch(transmissionRpcUrl.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(sessionId ? { 'X-Transmission-Session-Id': sessionId } : {}),
      },
      body: JSON.stringify({ method, arguments: args ?? {} }),
      signal,
    })
  }

  try {
    let response = await request()
    if (response.status === 409) {
      sessionId = response.headers.get('x-transmission-session-id') || ''
      if (!sessionId) throw new Error('Transmission did not provide an RPC session ID.')
      response = await request()
    }

    if (!response.ok) throw new Error(`Transmission RPC returned HTTP ${response.status}.`)
    const payload = transmissionEnvelopeSchema.safeParse(await response.json())
    if (!payload.success) throw new Error('Transmission returned an invalid RPC response.')
    if (payload.data.result !== 'success') throw new Error(payload.data.result || 'Transmission RPC request failed.')

    const result = transmissionResultSchemas[method].safeParse(payload.data.arguments ?? {})
    if (!result.success) throw new Error(`Transmission returned invalid data for ${method}.`)
    if (method === 'torrent-get' && 'torrents' in result.data && (!args || !('ids' in args) || args.ids === undefined)
      && result.data.torrents.every(hasActivityFields)) {
      lastTorrentActivity = summarizeTorrentActivity(result.data.torrents)
    }
    // The result schema above is selected by this request's method.
    return result.data as TransmissionResult<Method>
  } catch (error) {
    if ((error instanceof Error && error.name === 'TimeoutError') || signal?.reason?.name === 'TimeoutError') {
      void logTransmissionTimeout(method, startedAt, storageBefore)
    }
    throw error
  }
}

export async function getTransmissionState() {
  try {
    const session = await transmissionRpc('session-get')
    return { online: true, version: session.version || null }
  } catch (error) {
    return { online: false, version: null, error: error instanceof Error ? error.message : 'Transmission RPC request failed.' }
  }
}

export async function getTransmissionTransferTotals() {
  try {
    const stats = await transmissionRpc('session-stats')
    return stats['cumulative-stats']
  } catch {
    return null
  }
}
