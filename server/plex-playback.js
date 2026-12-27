import { X509Certificate } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import WebSocket from 'ws'
import { APP_VERSION, config } from './config.ts'
import { playbackPairingFile } from './playback-devices.js'

const { ssapCertFile: SSAP_CERT_FILE, plexApiUrl: PLEX_BASE_URL, plexTokenFile: PLEX_TOKEN_FILE, plexPlaybackUrl } = config
const PLEX_CLIENT_ID = 'reel-universe'
const PLEX_COLD_READY_DELAY_MS = 10_000
const PLEX_CLIENT_READY_ATTEMPTS = 15
const PLEX_CLIENT_POLL_INTERVAL_MS = 1_000
const PLEX_REQUEST_TIMEOUT_MS = 8_000
const MAX_POSTER_BYTES = 1024 * 1024

let requestSequence = Math.floor(Date.now() / 1000) % 2_000_000_000
const playbackRuns = new Set()

const SSAP_MANIFEST = {
  manifestVersion: 1,
  appVersion: '1.1',
  permissions: ['LAUNCH', 'READ_APP_STATUS', 'READ_INSTALLED_APPS', 'READ_RUNNING_APPS'],
}

function playbackError(message, statusCode = 502) {
  return Object.assign(new Error(message), { statusCode })
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function nextCommandId() {
  requestSequence = (requestSequence + 1) % 2_000_000_000 || 1
  return String(requestSequence)
}

async function readClientKey(keyFile) {
  try {
    return (await readFile(keyFile, 'utf8')).trim()
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

async function saveClientKey(keyFile, key) {
  await mkdir(new URL('.', keyFile), { recursive: true, mode: 0o700 })
  await writeFile(keyFile, `${key}\n`, { mode: 0o600 })
  await chmod(keyFile, 0o600)
}

function responseError(message) {
  if (message.type === 'error') return playbackError(`LG SSAP error: ${message.error || 'unknown error'}`)
  if (message.payload?.returnValue === false) {
    return playbackError(`LG SSAP request failed: ${message.payload.errorText || message.payload.errorCode || 'unknown error'}`)
  }
  return null
}

class SsapClient {
  constructor(socket) {
    this.socket = socket
    this.pending = new Map()
    this.sequence = 0
  }

  request(uri, payload = {}, timeoutMs = 8_000) {
    const id = `reel-library-${++this.sequence}`
    return new Promise((resolve, reject) => {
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

  handleMessage(message) {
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

async function connectSsap(tv) {
  const keyFile = playbackPairingFile(tv.id)
  const [clientKey, certificate] = await Promise.all([readClientKey(keyFile), readFile(SSAP_CERT_FILE)])
  const fingerprint = new X509Certificate(certificate).fingerprint256

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://${tv.address}:3001`, {
      ca: certificate,
      allowPartialTrustChain: true,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, peer) => (
        peer.fingerprint256 === fingerprint ? undefined : new Error('LG SSAP certificate does not match the configured certificate.')
      ),
      handshakeTimeout: 8_000,
    })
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

    const fail = (error) => {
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
      let message
      try {
        message = JSON.parse(String(event.data))
      } catch {
        fail(playbackError('LG TV returned an unreadable SSAP response.'))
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
          fail(playbackError(`Could not save the LG pairing key: ${saveError.message}`))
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

export function findPlexApp(apps) {
  return (Array.isArray(apps) ? apps : []).find((app) => {
    const searchable = [app.id, app.title, app.name].filter(Boolean).join(' ')
    return /\bplex\b/i.test(searchable)
  }) || null
}

export function findPlexLibraryForFolder(sections, folder) {
  return [sections ?? []].flat().find((section) => [section?.Location ?? []].flat().some((location) => (
    typeof location?.path === 'string' && path.resolve(location.path) === folder
  )))
}

export async function launchPlexViaSsap(tv) {
  const client = await connectSsap(tv)

  try {
    const list = await client.request('ssap://com.webos.applicationManager/listApps')
    const plexApp = findPlexApp(list.apps)
    if (!plexApp?.id) throw playbackError('The Plex application was not found on the LG TV.')

    let coldStart = true
    try {
      const preLaunchState = await client.request('ssap://system.launcher/getAppState', { id: plexApp.id })
      coldStart = !preLaunchState.running
    } catch (error) {
      if (!/403 access denied/i.test(error.message)) throw error
    }
    await client.request('ssap://system.launcher/launch', { id: plexApp.id })
    await delay(1_000)

    const appState = await client.request('ssap://system.launcher/getAppState', { id: plexApp.id })
    if (!appState.running || !appState.visible) throw playbackError('Plex did not come to the foreground on the LG TV.')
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

export function isPlexPosterPath(value) {
  return typeof value === 'string' && /^\/library\/metadata\/\d+\/thumb(?:\/\d+)?$/.test(value)
}

export async function fetchPlexPoster(posterPath, { fetchImpl = fetch, readToken = readPlexToken } = {}) {
  if (!isPlexPosterPath(posterPath)) throw playbackError('Poster not found.', 404)

  const url = new URL('/photo/:/transcode', PLEX_BASE_URL)
  url.search = new URLSearchParams({
    url: posterPath, width: '400', height: '600', format: 'jpg', upscale: '0',
  })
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
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > MAX_POSTER_BYTES) throw playbackError('Plex poster is too large.')
    chunks.push(chunk)
  }
  if (size === 0) throw playbackError('Plex returned an empty poster.')
  return Buffer.concat(chunks, size)
}

export async function plexRequest(pathname, {
  method = 'GET',
  query = {},
  token,
  targetClient,
  timeoutMs = PLEX_REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
} = {}) {
  const url = new URL(pathname, PLEX_BASE_URL)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))

  const headers = {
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
  let payload = null
  if (text) {
    try { payload = JSON.parse(text) } catch { payload = text }
  }
  if (!response.ok) throw playbackError(`Plex ${pathname} returned HTTP ${response.status}.`)
  return payload
}

async function waitForTargetPlexClient({ targetClient, token, requestPlex, wait, now }) {
  const deadline = now() + PLEX_CLIENT_READY_ATTEMPTS * PLEX_CLIENT_POLL_INTERVAL_MS
  for (let attempt = 1; attempt <= PLEX_CLIENT_READY_ATTEMPTS; attempt += 1) {
    const remainingMs = Math.ceil(deadline - now())
    if (remainingMs <= 0) break

    try {
      const clients = await requestPlex('/clients', { token, timeoutMs: Math.min(PLEX_REQUEST_TIMEOUT_MS, remainingMs) })
      const servers = clients?.MediaContainer?.Server
      const available = Array.isArray(servers) ? servers : servers ? [servers] : []
      if (available.some((client) => client.machineIdentifier === targetClient)) return
    } catch (error) {
      if (error?.name !== 'TimeoutError') throw error
    }

    if (attempt === PLEX_CLIENT_READY_ATTEMPTS || deadline - now() <= PLEX_CLIENT_POLL_INTERVAL_MS) break
    await wait(PLEX_CLIENT_POLL_INTERVAL_MS)
  }
  throw playbackError('Plex on the LG TV did not become ready after launch.', 504)
}

async function plexMachineIdentifier(requestPlex, token) {
  const identity = await requestPlex('/identity', { token })
  const machineIdentifier = identity?.MediaContainer?.machineIdentifier
  if (typeof machineIdentifier !== 'string' || !machineIdentifier) throw playbackError('Plex did not return a server identifier.')
  return machineIdentifier
}

export async function plexWebMovieUrl({ ratingKey }, { requestPlex = plexRequest } = {}) {
  const machineIdentifier = await plexMachineIdentifier(requestPlex)
  const key = encodeURIComponent(`/library/metadata/${ratingKey}`)
  return `${plexPlaybackUrl.origin}/web/index.html#!/server/${encodeURIComponent(machineIdentifier)}/details?key=${key}`
}

async function runPlayback({ ratingKey, mediaIndex, offset = 0 }, tv, {
  launchPlex = launchPlexViaSsap,
  requestPlex = plexRequest,
  readToken = readPlexToken,
  wait = delay,
  now = () => performance.now(),
} = {}) {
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
  const queueId = queue?.MediaContainer?.playQueueID
  if (!queueId) throw playbackError('Plex did not return a play queue ID.')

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
  return { ok: true }
}

export async function playInPlex(media, tv, options) {
  if (playbackRuns.has(tv.id)) throw playbackError('Plex is already starting playback on this TV.', 409)
  playbackRuns.add(tv.id)
  try {
    return await runPlayback(media, tv, options)
  } finally {
    playbackRuns.delete(tv.id)
  }
}
