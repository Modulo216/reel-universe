import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { readFile } from 'node:fs/promises'
import { createConnection, isIPv4 } from 'node:net'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const PLAYBACK_DEVICES_FILE = new URL('../config/playback-tvs.json', import.meta.url)
export const MAX_PLAYBACK_DEVICE_ID_LENGTH = 32
const ID_PATTERN = new RegExp(`^[a-z0-9][a-z0-9-]{0,${MAX_PLAYBACK_DEVICE_ID_LENGTH - 1}}$`)
const MAC_PATTERN = /^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i
const PLEX_ID_PATTERN = /^[a-z0-9-]{1,128}$/i
const SSDP_SERVICE = 'urn:lge-com:service:webos-second-screen:1'
const SSDP_ADDRESS = '239.255.255.250'
const SSDP_PORT = 1900

export function isPlaybackDeviceId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id)
}

export function playbackPairingFile(id) {
  if (!isPlaybackDeviceId(id)) throw new Error('Invalid playback TV ID.')
  return new URL(`../config/playback-${id}.key`, import.meta.url)
}

export async function readPlaybackDevices(file = PLAYBACK_DEVICES_FILE) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function readNeighbors(address) {
  const { stdout } = await exec('ip', ['-j', '-4', 'neigh', 'show', ...(address ? ['to', address] : [])], {
    timeout: 2_000, maxBuffer: 16 * 1024,
  })
  return JSON.parse(stdout)
}

function discoverWebOsAddresses() {
  const request = Buffer.from([
    'M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`, 'MAN: "ssdp:discover"',
    'MX: 1', `ST: ${SSDP_SERVICE}`, '', '',
  ].join('\r\n'))

  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    const addresses = new Set()
    let done = false
    const timer = setTimeout(finish, 1_500)

    function finish() {
      if (done) return
      done = true
      clearTimeout(timer)
      try { socket.close() } catch { /* The socket may have failed to bind. */ }
      resolve(addresses)
    }

    socket.once('error', finish)
    socket.on('message', (message, { address }) => {
      const [status, ...headers] = message.toString('ascii').toLowerCase().split('\r\n')
      if (status.startsWith('http/1.1 200') && headers.some((line) => (
        line.startsWith('st:') && line.slice(3).trim() === SSDP_SERVICE
      ))) addresses.add(address)
    })
    socket.bind(0, () => {
      if (done) return
      try {
        socket.setMulticastTTL(1)
        socket.send(request, SSDP_PORT, SSDP_ADDRESS, (error) => { if (error) finish() })
      } catch { finish() }
    })
  })
}

export function validatePlaybackDevices(devices) {
  if (!Array.isArray(devices) || devices.some((device) =>
    !isPlaybackDeviceId(device?.id)
    || typeof device.mac !== 'string' || !MAC_PATTERN.test(device.mac)
    || typeof device.plexClientId !== 'string' || !PLEX_ID_PATTERN.test(device.plexClientId)
  )) throw new Error('Reel Library playback TV configuration is invalid.')

  if (['id', 'mac', 'plexClientId'].some((key) =>
    new Set(devices.map((device) => device[key].toLowerCase())).size !== devices.length
  )) throw new Error('Reel Library playback TV configuration contains a duplicate device.')
}

function usableNeighbor(neighbor) {
  return isIPv4(neighbor.dst) && MAC_PATTERN.test(neighbor.lladdr)
    && !neighbor.state?.some((state) => state === 'FAILED' || state === 'INCOMPLETE')
}

function neighborMac(neighbors, address) {
  const macs = new Set(neighbors.filter((neighbor) => neighbor.dst === address && usableNeighbor(neighbor))
    .map(({ lladdr }) => lladdr.toLowerCase()))
  return macs.size === 1 ? [...macs][0] : null
}

function refreshNeighbor(address) {
  // Connecting to the webOS control port lets the OS resolve the local MAC.
  return new Promise((resolve) => {
    const connection = createConnection({ host: address, port: 3001, timeout: 750 })
    function finish() {
      connection.destroy()
      resolve()
    }
    connection.once('connect', finish)
    connection.once('timeout', finish)
    connection.once('error', finish)
  })
}

export async function discoverPlaybackTvs(clients, {
  discoverAddresses = discoverWebOsAddresses,
  loadNeighbors = readNeighbors,
  refreshAddress = refreshNeighbor,
} = {}) {
  if (!clients.length) return []
  const addresses = await discoverAddresses()
  const playersByAddress = new Map()
  for (const client of clients) {
    const address = [client?.address, client?.host].find(isIPv4)
    const plexClientId = client?.machineIdentifier
    if (!addresses.has(address) || typeof plexClientId !== 'string' || !PLEX_ID_PATTERN.test(plexClientId) ||
        /^Plex Web$/i.test(client.product)) continue
    const players = playersByAddress.get(address) || new Map()
    players.set(plexClientId.toLowerCase(), client)
    playersByAddress.set(address, players)
  }
  const matches = [...playersByAddress].filter(([, players]) => players.size === 1)
  if (!matches.length) return []

  let neighbors = await loadNeighbors()
  const missing = matches.filter(([address]) => !neighborMac(neighbors, address))
  if (missing.length) {
    await Promise.all(missing.map(([address]) => refreshAddress(address)))
    neighbors = await loadNeighbors()
  }

  const tvs = matches.flatMap(([address, players]) => {
    const mac = neighborMac(neighbors, address)
    if (!mac) return []
    const { name, machineIdentifier: plexClientId } = [...players.values()][0]
    return [{ name, address, mac, plexClientId }]
  })
  return tvs.filter((tv) => tvs.filter((other) => other.mac === tv.mac ||
    other.plexClientId.toLowerCase() === tv.plexClientId.toLowerCase()).length === 1)
}

function playbackTarget(device, address) {
  return { id: device.id, address, plexClientId: device.plexClientId }
}

async function requestTv(remoteAddress, devices, loadNeighbors) {
  // Identify the requesting TV by the socket's peer and its configured MAC.
  const address = (remoteAddress || '').replace(/^::ffff:/, '')
  if (!devices.length || !isIPv4(address) || address.startsWith('127.')) return null

  const macAddress = neighborMac(await loadNeighbors(address), address)
  if (!macAddress) return null

  const device = devices.find(({ mac }) => mac.toLowerCase() === macAddress)
  return device ? playbackTarget(device, address) : null
}

export async function resolvePlaybackDestination(remoteAddress, {
  tvId,
  loadDevices = readPlaybackDevices,
  loadNeighbors = readNeighbors,
  discoverAddresses = discoverWebOsAddresses,
} = {}) {
  if (tvId !== undefined && !isPlaybackDeviceId(tvId)) {
    throw Object.assign(new Error('Select a configured TV.'), { statusCode: 400 })
  }

  const devices = await loadDevices()
  validatePlaybackDevices(devices)
  const tv = await requestTv(remoteAddress, devices, loadNeighbors)
  if (tv) {
    if (tvId && tvId !== tv.id) {
      throw Object.assign(new Error('Playback from this TV must target this TV.'), { statusCode: 403 })
    }
    return { tv }
  }
  if (!tvId) return { tvs: devices.map(({ id }) => ({ id, label: id })) }

  const device = devices.find(({ id }) => id === tvId)
  if (!device) throw Object.assign(new Error('This TV is not configured for playback.'), { statusCode: 404 })

  // Discovery supplies current addresses. Accept only the selected TV's configured MAC.
  const discovered = await discoverAddresses()
  const neighbors = (await loadNeighbors()).filter((neighbor) => (
    usableNeighbor(neighbor) && neighbor.lladdr.toLowerCase() === device.mac.toLowerCase()
  ))
  const discoveredMatches = neighbors.filter(({ dst }) => discovered.has(dst))
  const candidates = discoveredMatches.length ? discoveredMatches : neighbors.filter(({ state }) => state?.includes('REACHABLE'))
  const addresses = new Set(candidates.map(({ dst }) => dst))
  if (addresses.size !== 1) {
    throw Object.assign(new Error(`${device.id} is unavailable. Turn it on and try again.`), { statusCode: 503 })
  }
  return { tv: playbackTarget(device, [...addresses][0]) }
}
