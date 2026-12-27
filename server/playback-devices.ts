import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { readFile } from 'node:fs/promises'
import { createConnection, isIPv4 } from 'node:net'
import { promisify } from 'node:util'
import { neighborTableSchema, playbackDeviceIdSchema, playbackDevicesSchema, plexClientIdSchema } from './schemas/playback-devices.ts'
import type { Neighbor, PlaybackDevice } from './schemas/playback-devices.ts'
import { plexClientListSchema } from './schemas/plex.ts'
import type { PlexClient } from './schemas/plex.ts'

export { MAX_PLAYBACK_DEVICE_ID_LENGTH } from './schemas/playback-devices.ts'

const exec = promisify(execFile)
export const PLAYBACK_DEVICES_FILE = new URL('../config/playback-tvs.json', import.meta.url)
const SSDP_SERVICE = 'urn:lge-com:service:webos-second-screen:1'
const SSDP_ADDRESS = '239.255.255.250'
const SSDP_PORT = 1900

export type PlaybackTarget = { id: string; address: string; plexClientId: string }
type LoadNeighbors = (address?: string) => Promise<unknown>

export function isPlaybackDeviceId(id: unknown): id is string {
  return playbackDeviceIdSchema.safeParse(id).success
}

export function playbackPairingFile(id: unknown) {
  if (!isPlaybackDeviceId(id)) throw new Error('Invalid playback TV ID.')
  return new URL(`../config/playback-${id}.key`, import.meta.url)
}

export async function readPlaybackDevices(file: string | URL = PLAYBACK_DEVICES_FILE) {
  try {
    return validatePlaybackDevices(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}

async function readNeighbors(address?: string): Promise<unknown> {
  const { stdout } = await exec('ip', ['-j', '-4', 'neigh', 'show', ...(address ? ['to', address] : [])], {
    timeout: 2_000, maxBuffer: 16 * 1024,
  })
  return JSON.parse(stdout)
}

async function loadNeighborTable(loadNeighbors: LoadNeighbors, address?: string) {
  const result = neighborTableSchema.safeParse(await loadNeighbors(address))
  if (!result.success) throw new Error('Reel Library could not read the IPv4 neighbor table.')
  return result.data
}

function discoverWebOsAddresses() {
  const request = Buffer.from([
    'M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`, 'MAN: "ssdp:discover"',
    'MX: 1', `ST: ${SSDP_SERVICE}`, '', '',
  ].join('\r\n'))

  return new Promise<Set<string>>((resolve) => {
    const socket = createSocket('udp4')
    const addresses = new Set<string>()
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

export function validatePlaybackDevices(devices: unknown) {
  const result = playbackDevicesSchema.safeParse(devices)
  if (result.success) return result.data
  if (result.error.issues.every(({ code }) => code === 'custom')) {
    throw new Error('Reel Library playback TV configuration contains a duplicate device.')
  }
  throw new Error('Reel Library playback TV configuration is invalid.')
}

function usableNeighbor(neighbor: Neighbor) {
  return !neighbor.state?.some((state) => state === 'FAILED' || state === 'INCOMPLETE')
}

function neighborMac(neighbors: Neighbor[], address: string) {
  const macs = new Set(neighbors.filter((neighbor) => neighbor.dst === address && usableNeighbor(neighbor))
    .map(({ lladdr }) => lladdr.toLowerCase()))
  return macs.size === 1 ? [...macs][0] : null
}

function refreshNeighbor(address: string) {
  // Connecting to the webOS control port lets the OS resolve the local MAC.
  return new Promise<void>((resolve) => {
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

export async function discoverPlaybackTvs(input: unknown, {
  discoverAddresses = discoverWebOsAddresses,
  loadNeighbors = readNeighbors,
  refreshAddress = refreshNeighbor,
}: {
  discoverAddresses?: typeof discoverWebOsAddresses
  loadNeighbors?: LoadNeighbors
  refreshAddress?: typeof refreshNeighbor
} = {}) {
  const { data: clients } = plexClientListSchema.safeParse(input)
  if (!clients?.length) return []
  const addresses = await discoverAddresses()
  const playersByAddress = new Map<string, Map<string, PlexClient>>()
  for (const client of clients) {
    const address = [client.address, client.host].find((value) => typeof value === 'string' && isIPv4(value))
    const plexClientId = client.machineIdentifier
    if (!address || !addresses.has(address) || !plexClientIdSchema.safeParse(plexClientId).success ||
        /^Plex Web$/i.test(client.product ?? '')) continue
    const players = playersByAddress.get(address) || new Map<string, PlexClient>()
    players.set(plexClientId.toLowerCase(), client)
    playersByAddress.set(address, players)
  }
  const matches = [...playersByAddress].filter(([, players]) => players.size === 1)
  if (!matches.length) return []

  let neighbors = await loadNeighborTable(loadNeighbors)
  const missing = matches.filter(([address]) => !neighborMac(neighbors, address))
  if (missing.length) {
    await Promise.all(missing.map(([address]) => refreshAddress(address)))
    neighbors = await loadNeighborTable(loadNeighbors)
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

function playbackTarget(device: PlaybackDevice, address: string): PlaybackTarget {
  return { id: device.id, address, plexClientId: device.plexClientId }
}

async function requestTv(remoteAddress: string | undefined, devices: PlaybackDevice[], loadNeighbors: LoadNeighbors) {
  // Identify the requesting TV by the socket's peer and its configured MAC.
  const address = (remoteAddress || '').replace(/^::ffff:/, '')
  if (!devices.length || !isIPv4(address) || address.startsWith('127.')) return null

  const macAddress = neighborMac(await loadNeighborTable(loadNeighbors, address), address)
  if (!macAddress) return null

  const device = devices.find(({ mac }) => mac.toLowerCase() === macAddress)
  return device ? playbackTarget(device, address) : null
}

export async function resolvePlaybackDestination(remoteAddress: string | undefined, {
  tvId,
  loadDevices = readPlaybackDevices,
  loadNeighbors = readNeighbors,
  discoverAddresses = discoverWebOsAddresses,
}: {
  tvId?: unknown
  loadDevices?: () => Promise<unknown>
  loadNeighbors?: LoadNeighbors
  discoverAddresses?: typeof discoverWebOsAddresses
} = {}) {
  if (tvId !== undefined && !isPlaybackDeviceId(tvId)) {
    throw Object.assign(new Error('Select a configured TV.'), { statusCode: 400 })
  }

  const devices = validatePlaybackDevices(await loadDevices())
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
  const neighbors = (await loadNeighborTable(loadNeighbors)).filter((neighbor) => (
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
