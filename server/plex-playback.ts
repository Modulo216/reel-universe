import { X509Certificate } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import type { RequestOptions } from 'node:https'
import WebSocket from 'ws'
import type { LibraryPlaybackResponse, PlexPlaybackCounts } from '../shared/api.ts'
import { APP_VERSION, config } from './config.ts'
import { playbackPairingFile } from './playback-devices.ts'
import type { PlaybackTarget } from './playback-devices.ts'
import {
  plexClientsResponseSchema, plexIdentityResponseSchema, plexPlaybackSessionsSchema, plexPosterPathSchema, plexQueueResponseSchema,
} from './schemas/plex.ts'
import { ssapAppListSchema, ssapAppStateSchema, ssapMessageSchema } from './schemas/ssap.ts'
import type { SsapMessage } from './schemas/ssap.ts'

const { ssapCertFile: SSAP_CERT_FILE, plexApiUrl: PLEX_BASE_URL, plexTokenFile: PLEX_TOKEN_FILE, plexPlaybackUrl } = config
const PLEX_CLIENT_ID = 'reel-universe'
const PLEX_COLD_READY_DELAY_MS = 10_000
const PLEX_CLIENT_READY_ATTEMPTS = 15
const PLEX_CLIENT_POLL_INTERVAL_MS = 1_000
const PLEX_REQUEST_TIMEOUT_MS = 8_000
const MAX_POSTER_BYTES = 1024 * 1024

let requestSequence = Math.floor(Date.now() / 1000) % 2_000_000_000
const playbackRuns = new Set<string>()

const SSAP_MANIFEST = {
  manifestVersion: 1,
  appVersion: '1.1',
  permissions: ['LAUNCH', 'READ_APP_STATUS', 'READ_INSTALLED_APPS', 'READ_RUNNING_APPS'],
}

type PlexRequestOptions = {
  method?: string
  query?: Record<string, string | number | boolean | undefined>
  token?: string
  targetClient?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

type PlaybackMedia = { ratingKey: string; mediaIndex: number; offset?: number }
type PlaybackTiming = {
  requestPlex: typeof plexRequest
  wait: (milliseconds: number) => Promise<void>
  now: () => number
}
type PlaybackOptions = Partial<PlaybackTiming> & {
  launchPlex?: typeof launchPlexViaSsap
  readToken?: typeof readPlexToken
}

function playbackError(message: string, statusCode = 502) {
  return Object.assign(new Error(message), { statusCode })
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
}

function nextCommandId() {
  requestSequence = (requestSequence + 1) % 2_000_000_000 || 1
  return String(requestSequence)
}

async function readClientKey(keyFile: URL) {
  try {
    return (await readFile(keyFile, 'utf8')).trim()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return ''
    throw error
  }
}

async function saveClientKey(keyFile: URL, key: string) {
  await mkdir(new URL('.', keyFile), { recursive: true, mode: 0o700 })
  await writeFile(keyFile, `${key}\n`, { mode: 0o600 })
  await chmod(keyFile, 0o600)
}

function responseError(message: SsapMessage) {
  if (message.type === 'error') return playbackError(`LG SSAP error: ${message.error || 'unknown error'}`)
  if (message.payload?.returnValue === false) {
    return playbackError(`LG SSAP request failed: ${message.payload.errorText || message.payload.errorCode || 'unknown error'}`)
  }
  return null
}

class SsapClient {
  private readonly socket: WebSocket
  private readonly pending = new Map<string, {
    resolve: (payload: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  private sequence = 0

  constructor(socket: WebSocket) {
    this.socket = socket
  }

  request(uri: string, payload: Record<string, unknown> = {}, timeoutMs = 8_000) {
    const id = `reel-library-${++this.sequence}`
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(playbackError(`LG SSAP request timed out: ${uri}`, 504))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, type: 'request', uri, payload }), (error) => {
        if (!error) return
        clearTimeout(timer)
        this.pending.delete(id)
        reject(playbackError('Could not send the LG SSAP request.'))
      })
    })
  }

  handleMessage(message: SsapMessage) {
    if (!message.id) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    const error = responseError(message)
    if (error) pending.reject(error)
    else pending.resolve(message.payload || {})
  }

  close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(playbackError('LG SSAP connection closed before the request completed.'))
    }
    this.pending.clear()
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.terminate()
  }
}

async function connectSsap(tv: PlaybackTarget) {
  const keyFile = playbackPairingFile(tv.id)
  const [clientKey, certificate] = await Promise.all([readClientKey(keyFile), readFile(SSAP_CERT_FILE)])
  const fingerprint = new X509Certificate(certificate).fingerprint256

  return new Promise<SsapClient>((resolve, reject) => {
    // ws forwards these options to Node's HTTPS client.
    const options: RequestOptions & { handshakeTimeout: number } = {
      ca: certificate,
      allowPartialTrustChain: true,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, peer) => (
        peer.fingerprint256 === fingerprint ? undefined : new Error('LG SSAP certificate does not match the configured certificate.')
      ),
      handshakeTimeout: 8_000,
    }
    const socket = new WebSocket(`wss://${tv.address}:3001`, options)
    const client = new SsapClient(socket)
    let settled = false
    let prompted = false

    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      client.close()
      reject(playbackError(
        prompted
          ? 'LG TV pairing timed out. Accept the connection prompt on the TV, then try again.'
          : 'LG TV SSAP connection timed out.',
        504,
      ))
    }, clientKey ? 12_000 : 45_000)

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      client.close()
      reject(error)
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({
        id: 'reel-library-register',
        type: 'register',
        payload: {
          pairingType: 'PROMPT',
          manifest: SSAP_MANIFEST,
          ...(clientKey ? { 'client-key': clientKey } : {}),
        },
      }))
    })

    socket.addEventListener('message', async (event) => {
      let message: SsapMessage
      try {
        message = ssapMessageSchema.parse(JSON.parse(String(event.data)))
      } catch {
        if (settled) client.close()
        else fail(playbackError('LG TV returned an unreadable SSAP response.'))
        return
      }

      if (message.id !== 'reel-library-register') {
        client.handleMessage(message)
        return
      }

      const error = responseError(message)
      if (error) {
        fail(error)
        return
      }

      const newKey = message.payload?.['client-key']
      if (typeof newKey === 'string' && newKey) {
        try {
          if (newKey !== clientKey) await saveClientKey(keyFile, newKey)
        } catch (saveError) {
          const message = saveError instanceof Error ? saveError.message : String(saveError)
          fail(playbackError(`Could not save the LG pairing key: ${message}`))
          return
        }
        if (!settled) {
          settled = true
          clearTimeout(timeout)
          resolve(client)
        }
        return
      }

      if (!prompted) {
        prompted = true
        console.info(`[Reel Library] Awaiting LG TV pairing approval on ${tv.id}.`)
      }
    })

    socket.addEventListener('error', (event) => {
      if (settled) client.close()
      else fail(playbackError(`Could not connect to the LG TV over SSAP: ${event.message}`))
    })
    socket.addEventListener('close', () => {
      if (settled) client.close()
      else fail(playbackError('LG TV closed the SSAP connection before pairing completed.'))
    })
  })
}

export function findPlexApp(apps: unknown) {
  const parsed = ssapAppListSchema.safeParse(apps)
  if (!parsed.success) return null
  return parsed.data.find((app) => {
    const searchable = [app.id, app.title, app.name].filter(Boolean).join(' ')
    return /\bplex\b/i.test(searchable)
  }) || null
}

export async function launchPlexViaSsap(tv: PlaybackTarget) {
  const client = await connectSsap(tv)

  try {
    const list = await client.request('ssap://com.webos.applicationManager/listApps')
    const plexApp = findPlexApp(list && typeof list === 'object' && 'apps' in list ? list.apps : undefined)
    if (!plexApp?.id) throw playbackError('The Plex application was not found on the LG TV.')

    let coldStart = true
    try {
      const state = ssapAppStateSchema.safeParse(await client.request('ssap://system.launcher/getAppState', { id: plexApp.id }))
      if (!state.success) throw playbackError('LG returned an invalid Plex app state.')
      coldStart = !state.data.running
    } catch (error) {
      if (!(error instanceof Error && /403 access denied/i.test(error.message))) throw error
    }
    await client.request('ssap://system.launcher/launch', { id: plexApp.id })
    await delay(1_000)

    const appState = ssapAppStateSchema.safeParse(await client.request('ssap://system.launcher/getAppState', { id: plexApp.id }))
    if (!appState.success || !appState.data.running || !appState.data.visible) {
      throw playbackError('Plex did not come to the foreground on the LG TV.')
    }
    return { coldStart }
  } finally {
    client.close()
  }
}

async function readPlexToken() {
  const token = (await readFile(PLEX_TOKEN_FILE, 'utf8')).trim()
  if (!token) throw playbackError('The Plex token file is empty.')
  return token
}

export function isPlexPosterPath(value: unknown): value is string {
  return plexPosterPathSchema.safeParse(value).success
}

export async function fetchPlexPoster(posterPath: unknown, { fetchImpl = fetch, readToken = readPlexToken } = {}) {
  if (!isPlexPosterPath(posterPath)) throw playbackError('Poster not found.', 404)

  const url = new URL('/photo/:/transcode', PLEX_BASE_URL)
  url.search = new URLSearchParams({
    url: posterPath, width: '400', height: '600', format: 'jpg', upscale: '0',
  }).toString()
  const response = await fetchImpl(url, {
    headers: { Accept: 'image/jpeg', 'X-Plex-Token': await readToken() },
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  })
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (!response.ok || !response.body || contentType !== 'image/jpeg'
    || Number(response.headers.get('content-length')) > MAX_POSTER_BYTES) {
    await response.body?.cancel()
    throw playbackError('Plex poster is unavailable.', response.status === 404 ? 404 : 502)
  }

  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > MAX_POSTER_BYTES) throw playbackError('Plex poster is too large.')
    chunks.push(chunk)
  }
  if (size === 0) throw playbackError('Plex returned an empty poster.')
  return Buffer.concat(chunks, size)
}

export async function plexRequest(pathname: string, {
  method = 'GET',
  query = {},
  token,
  targetClient,
  timeoutMs = PLEX_REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
}: PlexRequestOptions = {}): Promise<unknown> {
  const url = new URL(pathname, PLEX_BASE_URL)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Plex-Token': token ?? await readPlexToken(),
    'X-Plex-Client-Identifier': PLEX_CLIENT_ID,
    'X-Plex-Device': 'API',
    'X-Plex-Device-Name': 'Reel Universe',
    'X-Plex-Platform': 'Linux',
    'X-Plex-Platform-Version': '1',
    'X-Plex-Product': 'Reel Universe',
    'X-Plex-Version': APP_VERSION,
  }
  if (targetClient) headers['X-Plex-Target-Client-Identifier'] = targetClient

  const response = await fetchImpl(url, {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try { payload = JSON.parse(text) } catch { payload = text }
  }
  if (!response.ok) throw playbackError(`Plex ${pathname} returned HTTP ${response.status}.`)
  return payload
}

function hasTranscodeDecision(decisions: {
  audioDecision?: string | null; videoDecision?: string | null; subtitleDecision?: string | null
} | null | undefined) {
  return decisions?.audioDecision === 'transcode' || decisions?.videoDecision === 'transcode'
    || decisions?.subtitleDecision === 'burn'
}

export async function getPlexPlaybackCounts(requestPlex = plexRequest): Promise<PlexPlaybackCounts | null> {
  try {
    const result = plexPlaybackSessionsSchema.safeParse(await requestPlex('/status/sessions', { timeoutMs: 4000 }))
    if (!result.success) return null
    const { size, Metadata } = result.data.MediaContainer
    if (!Metadata) return size === 0 ? { activeStreams: 0, transcodingStreams: 0 } : null

    const sessions = Metadata.filter((session) => session !== null)
    if (sessions.length !== Metadata.length || (size !== undefined && size !== sessions.length)) return null

    // Direct Stream can have a transcode session that copies the audio and video.
    const transcodingStreams = sessions.filter((session) => (
      hasTranscodeDecision(session.TranscodeSession) || session.Media.some((media) => (
        media && media.selected !== false && (hasTranscodeDecision(media) || media.Part.some((part) => (
          part && part.selected !== false && part.Stream.some((stream) => (
            stream && stream.selected !== false && (stream.decision === 'transcode' || stream.decision === 'burn')
          ))
        )))
      ))
    )).length
    return { activeStreams: sessions.length, transcodingStreams }
  } catch {
    return null
  }
}

export function parsePlexClients(payload: unknown) {
  const parsed = plexClientsResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data.MediaContainer.Server : []
}

async function waitForTargetPlexClient({ targetClient, token, requestPlex, wait, now }: PlaybackTiming & {
  targetClient: string; token: string
}) {
  const deadline = now() + PLEX_CLIENT_READY_ATTEMPTS * PLEX_CLIENT_POLL_INTERVAL_MS
  for (let attempt = 1; attempt <= PLEX_CLIENT_READY_ATTEMPTS; attempt += 1) {
    const remainingMs = Math.ceil(deadline - now())
    if (remainingMs <= 0) break

    try {
      const clients = await requestPlex('/clients', { token, timeoutMs: Math.min(PLEX_REQUEST_TIMEOUT_MS, remainingMs) })
      if (parsePlexClients(clients).some((client) => client.machineIdentifier === targetClient)) return
    } catch (error) {
      if (!(error instanceof Error && error.name === 'TimeoutError')) throw error
    }

    if (attempt === PLEX_CLIENT_READY_ATTEMPTS || deadline - now() <= PLEX_CLIENT_POLL_INTERVAL_MS) break
    await wait(PLEX_CLIENT_POLL_INTERVAL_MS)
  }
  throw playbackError('Plex on the LG TV did not become ready after launch.', 504)
}

async function plexMachineIdentifier(requestPlex: typeof plexRequest, token?: string) {
  const identity = plexIdentityResponseSchema.safeParse(await requestPlex('/identity', { token }))
  if (!identity.success) throw playbackError('Plex did not return a server identifier.')
  return identity.data.MediaContainer.machineIdentifier
}

export async function plexWebMovieUrl({ ratingKey }: Pick<PlaybackMedia, 'ratingKey'>, { requestPlex = plexRequest } = {}) {
  const machineIdentifier = await plexMachineIdentifier(requestPlex)
  const key = encodeURIComponent(`/library/metadata/${ratingKey}`)
  return `${plexPlaybackUrl.origin}/web/index.html#!/server/${encodeURIComponent(machineIdentifier)}/details?key=${key}`
}

async function runPlayback({ ratingKey, mediaIndex, offset = 0 }: PlaybackMedia, tv: PlaybackTarget, {
  launchPlex = launchPlexViaSsap,
  requestPlex = plexRequest,
  readToken = readPlexToken,
  wait = delay,
  now = () => performance.now(),
}: PlaybackOptions = {}) {
  const token = String(await readToken()).trim()
  if (!token) throw playbackError('The Plex token file is empty.')
  const machineIdentifier = await plexMachineIdentifier(requestPlex, token)

  const launch = await launchPlex(tv)
  if (launch.coldStart) await wait(PLEX_COLD_READY_DELAY_MS)
  await waitForTargetPlexClient({ targetClient: tv.plexClientId, token, requestPlex, wait, now })

  const key = `/library/metadata/${ratingKey}`
  const queue = await requestPlex('/playQueues', {
    method: 'POST',
    token,
    query: {
      type: 'video',
      uri: `server://${machineIdentifier}/com.plexapp.plugins.library${key}`,
      shuffle: 0,
      repeat: 0,
    },
  })
  const parsedQueue = plexQueueResponseSchema.safeParse(queue)
  if (!parsedQueue.success) throw playbackError('Plex did not return a play queue ID.')
  const queueId = parsedQueue.data.MediaContainer.playQueueID

  await requestPlex('/player/playback/playMedia', {
    token,
    targetClient: tv.plexClientId,
    query: {
      commandID: nextCommandId(),
      type: 'video',
      key,
      machineIdentifier,
      mediaIndex,
      address: plexPlaybackUrl.hostname,
      port: Number(plexPlaybackUrl.port || (plexPlaybackUrl.protocol === 'https:' ? 443 : 80)),
      protocol: plexPlaybackUrl.protocol.slice(0, -1),
      containerKey: `/playQueues/${queueId}`,
      offset,
    },
  })

  console.info(`[Reel Library] Plex accepted playback on ${tv.id} for queue ${queueId} (${launch.coldStart ? 'cold' : 'warm'} launch).`)
  return { ok: true as const }
}

export async function playInPlex(
  media: PlaybackMedia, tv: PlaybackTarget, options?: PlaybackOptions,
): Promise<Extract<LibraryPlaybackResponse, { ok: true }>> {
  if (playbackRuns.has(tv.id)) throw playbackError('Plex is already starting playback on this TV.', 409)
  playbackRuns.add(tv.id)
  try {
    return await runPlayback(media, tv, options)
  } finally {
    playbackRuns.delete(tv.id)
  }
}
