import { fork } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TV_IP = '192.168.0.213'
const SSAP_URL = `wss://${TV_IP}:3001`
const SSAP_KEY_FILE = process.env.LG_SSAP_KEY_FILE || path.join(homedir(), '.config/reel-universe/lg-tv-client-key')
const PLEX_BASE_URL = 'http://127.0.0.1:32400'
const PLEX_TOKEN_FILE = process.env.PLEX_TOKEN_FILE || path.join(homedir(), '.config/reel-relay/plex-token')
const PLEX_CLIENT_ID = 'reel-universe'
const PLEX_TARGET_CLIENT_ID = 'vxpcjwh4xmrqhd6xy9iq9up2'
const PLEX_SERVER_ID = '8e5bc7bfba44457f8982305729cf8279fb6b5bd9'
const PLEX_SERVER_ADDRESS = '192.168.0.25'
const AKIRA_RATING_KEY = '507'
const PLEX_WARM_READY_DELAY_MS = 0
const PLEX_COLD_READY_DELAY_MS = 10_000
const PLEX_CLIENT_READY_ATTEMPTS = 15

let requestSequence = Math.floor(Date.now() / 1000) % 2_000_000_000
let playbackRun = null

const SSAP_MANIFEST = {
  manifestVersion: 1,
  appVersion: '1.1',
  permissions: ['LAUNCH', 'READ_APP_STATUS', 'READ_INSTALLED_APPS', 'READ_RUNNING_APPS'],
}

function pocError(message, statusCode = 502) {
  return Object.assign(new Error(message), { statusCode })
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function nextCommandId() {
  requestSequence = (requestSequence + 1) % 2_000_000_000 || 1
  return String(requestSequence)
}

async function readClientKey() {
  try {
    return (await readFile(SSAP_KEY_FILE, 'utf8')).trim()
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

async function saveClientKey(key) {
  await mkdir(path.dirname(SSAP_KEY_FILE), { recursive: true, mode: 0o700 })
  await writeFile(SSAP_KEY_FILE, `${key}\n`, { mode: 0o600 })
  await chmod(SSAP_KEY_FILE, 0o600)
}

function responseError(message) {
  if (message.type === 'error') return pocError(`LG SSAP error: ${message.error || 'unknown error'}`)
  if (message.payload?.returnValue === false) {
    return pocError(`LG SSAP request failed: ${message.payload.errorText || message.payload.errorCode || 'unknown error'}`)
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
    const id = `reel-poc-${++this.sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(pocError(`LG SSAP request timed out: ${uri}`, 504))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, type: 'request', uri, payload }))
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
      pending.reject(pocError('LG SSAP connection closed before the request completed.'))
    }
    this.pending.clear()
    if (this.socket.readyState < 2) this.socket.close()
  }
}

async function connectSsap({ WebSocketImpl = WebSocket } = {}) {
  const clientKey = await readClientKey()

  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(SSAP_URL)
    const client = new SsapClient(socket)
    let settled = false
    let prompted = false

    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      client.close()
      reject(pocError(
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
      reject(error instanceof Error ? error : pocError(String(error)))
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({
        id: 'reel-poc-register',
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
        fail(pocError('LG TV returned an unreadable SSAP response.'))
        return
      }

      if (message.id !== 'reel-poc-register') {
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
          if (newKey !== clientKey) await saveClientKey(newKey)
        } catch (saveError) {
          fail(pocError(`Could not save the LG pairing key: ${saveError.message}`))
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
        console.info('[Play in Plex POC] Awaiting LG TV pairing approval.')
      }
    })

    socket.addEventListener('error', () => fail(pocError('Could not connect to the LG TV over SSAP.')))
    socket.addEventListener('close', () => {
      if (!settled) fail(pocError('LG TV closed the SSAP connection before pairing completed.'))
    })
  })
}

export function findPlexApp(apps) {
  return (Array.isArray(apps) ? apps : []).find((app) => {
    const searchable = [app.id, app.title, app.name].filter(Boolean).join(' ')
    return /\bplex\b/i.test(searchable)
  }) || null
}

async function launchPlexViaSsap() {
  console.info(`[Play in Plex POC] Connecting to LG TV ${TV_IP} over SSAP.`)
  const client = await connectSsap()

  try {
    const list = await client.request('ssap://com.webos.applicationManager/listApps')
    const plexApp = findPlexApp(list.apps)
    if (!plexApp?.id) throw pocError('The Plex application was not found in the LG TV app list.')

    let coldStart = true
    try {
      const preLaunchState = await client.request('ssap://system.launcher/getAppState', { id: plexApp.id })
      coldStart = !preLaunchState.running
    } catch (error) {
      if (!/403 access denied/i.test(error.message)) throw error
      console.info('[Play in Plex POC] Plex is stopped; LG denied pre-launch app-state access as expected.')
    }
    console.info(`[Play in Plex POC] Launching LG app ${plexApp.id}.`)
    await client.request('ssap://system.launcher/launch', { id: plexApp.id })
    await delay(1_000)

    const appState = await client.request('ssap://system.launcher/getAppState', { id: plexApp.id })
    if (!appState.running) throw pocError(`LG reported that Plex (${plexApp.id}) did not start.`)
    console.info(`[Play in Plex POC] Plex launch validated (running=${Boolean(appState.running)}, visible=${Boolean(appState.visible)}).`)
    return { plexAppId: plexApp.id, appState, coldStart }
  } finally {
    client.close()
  }
}

function launchPlexInSecureWorker() {
  return new Promise((resolve, reject) => {
    const worker = fork(fileURLToPath(import.meta.url), ['--ssap-worker'], {
      env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
      execArgv: [...process.execArgv, '--no-warnings'],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    let settled = false
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      worker.kill()
      reject(pocError('The secure LG SSAP launch worker timed out.', 504))
    }, 55_000)

    const settle = (callback) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback()
    }

    worker.once('message', (message) => {
      if (message?.ok) settle(() => resolve(message.result))
      else settle(() => reject(pocError(message?.error || 'The secure LG SSAP launch worker failed.', message?.statusCode)))
    })
    worker.once('error', (error) => settle(() => reject(pocError(`Could not start the secure LG SSAP launch worker: ${error.message}`))))
    worker.once('exit', (code) => {
      if (code && !settled) settle(() => reject(pocError(`The secure LG SSAP launch worker exited with code ${code}.`)))
    })
  })
}

async function plexRequest(pathname, {
  method = 'GET',
  query = {},
  token,
  targetClient = true,
  fetchImpl = fetch,
} = {}) {
  const url = new URL(pathname, PLEX_BASE_URL)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))

  const headers = {
    Accept: 'application/json',
    'X-Plex-Token': token,
    'X-Plex-Client-Identifier': PLEX_CLIENT_ID,
    'X-Plex-Device': 'API',
    'X-Plex-Device-Name': 'Reel Universe',
    'X-Plex-Platform': 'Linux',
    'X-Plex-Platform-Version': '1',
    'X-Plex-Product': 'Reel Universe',
    'X-Plex-Version': 'poc',
  }
  if (targetClient) headers['X-Plex-Target-Client-Identifier'] = PLEX_TARGET_CLIENT_ID

  const response = await fetchImpl(url, {
    method,
    headers,
    signal: AbortSignal.timeout(8_000),
  })

  const text = await response.text()
  let payload = null
  if (text) {
    try { payload = JSON.parse(text) } catch { payload = text }
  }
  if (!response.ok) throw pocError(`Plex ${pathname} returned HTTP ${response.status}.`)
  return payload
}

async function waitForTargetPlexClient({ token, requestPlex, wait }) {
  for (let attempt = 1; attempt <= PLEX_CLIENT_READY_ATTEMPTS; attempt += 1) {
    const clients = await requestPlex('/clients', { token, targetClient: false })
    const servers = clients?.MediaContainer?.Server
    const available = Array.isArray(servers) ? servers : servers ? [servers] : []
    if (available.some((client) => client.machineIdentifier === PLEX_TARGET_CLIENT_ID)) {
      console.info(`[Play in Plex POC] Fixed LG Plex client became ready after ${attempt} check(s).`)
      return
    }
    if (attempt < PLEX_CLIENT_READY_ATTEMPTS) await wait(1_000)
  }
  throw pocError('The fixed LG Plex client did not become ready after launch.', 504)
}

async function runPlayAkiraPoc({
  launchPlex = launchPlexInSecureWorker,
  requestPlex = plexRequest,
  readToken = () => readFile(PLEX_TOKEN_FILE, 'utf8'),
  wait = delay,
} = {}) {
  const token = String(await readToken()).trim()
  if (!token) throw pocError('The Plex token file is empty.')

  const launch = await launchPlex()
  const readyDelay = launch.coldStart ? PLEX_COLD_READY_DELAY_MS : PLEX_WARM_READY_DELAY_MS
  console.info(`[Play in Plex POC] ${launch.coldStart ? 'Cold' : 'Warm'} Plex launch; waiting ${readyDelay}ms for initialization.`)
  if (readyDelay) await wait(readyDelay)
  await waitForTargetPlexClient({ token, requestPlex, wait })

  console.info('[Play in Plex POC] Creating fixed Akira play queue.')
  const queue = await requestPlex('/playQueues', {
    method: 'POST',
    token,
    query: {
      type: 'video',
      uri: `server://${PLEX_SERVER_ID}/com.plexapp.plugins.library/library/metadata/${AKIRA_RATING_KEY}`,
      shuffle: 0,
      repeat: 0,
    },
  })
  const queueId = queue?.MediaContainer?.playQueueID
  if (!queueId) throw pocError('Plex did not return a play queue ID for Akira.')

  const commandID = nextCommandId()
  console.info(`[Play in Plex POC] Sending playMedia command ${commandID}.`)
  await requestPlex('/player/playback/playMedia', {
    token,
    query: {
      commandID,
      type: 'video',
      key: `/library/metadata/${AKIRA_RATING_KEY}`,
      machineIdentifier: PLEX_SERVER_ID,
      address: PLEX_SERVER_ADDRESS,
      port: 32400,
      protocol: 'http',
      containerKey: `/playQueues/${queueId}`,
      offset: 0,
    },
  })

  console.info(`[Play in Plex POC] Playback command accepted for queue ${queueId}.`)
  return {
    ok: true,
    title: 'Akira',
    ratingKey: AKIRA_RATING_KEY,
    queueId: String(queueId),
    plexAppId: launch.plexAppId,
  }
}

export async function playAkiraPoc(options) {
  if (playbackRun) throw pocError('The Play in Plex POC is already running.', 409)
  playbackRun = runPlayAkiraPoc(options)
  try {
    return await playbackRun
  } finally {
    playbackRun = null
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--ssap-worker') {
  launchPlexViaSsap()
    .then((result) => process.send?.({ ok: true, result }, () => process.exit(0)))
    .catch((error) => process.send?.({
      ok: false,
      error: error.message,
      statusCode: error.statusCode,
    }, () => process.exit(1)))
}
