import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const DEVICE_CONFIG = new URL('../config/playback-tvs.json', import.meta.url)
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
const MAC_PATTERN = /^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i

export function playbackPairingFile(id) {
  if (!ID_PATTERN.test(id)) throw new Error('Invalid playback TV ID.')
  return new URL(`../config/playback-${id}.key`, import.meta.url)
}

async function readDevices() {
  try {
    return JSON.parse(await readFile(DEVICE_CONFIG, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function readNeighbors(address) {
  const { stdout } = await exec('/usr/sbin/ip', ['-j', 'neigh', 'show', 'to', address], {
    timeout: 2_000, maxBuffer: 16 * 1024,
  })
  return JSON.parse(stdout)
}

function validateDevices(devices) {
  if (!Array.isArray(devices) || devices.some((device) =>
    typeof device?.id !== 'string' || !ID_PATTERN.test(device.id)
    || typeof device.mac !== 'string' || !MAC_PATTERN.test(device.mac)
    || typeof device.plexClientId !== 'string' || !/^[a-z0-9-]{1,128}$/i.test(device.plexClientId)
  )) throw new Error('Reel Library playback TV configuration is invalid.')

  if (['id', 'mac', 'plexClientId'].some((key) =>
    new Set(devices.map((device) => device[key].toLowerCase())).size !== devices.length
  )) throw new Error('Reel Library playback TV configuration contains a duplicate device.')
}

export async function resolvePlaybackTv(remoteAddress, {
  loadDevices = readDevices,
  loadNeighbors = readNeighbors,
} = {}) {
  const unavailable = () => Object.assign(
    new Error('Open Reel Universe on a configured LG TV to play in Plex.'), { statusCode: 403 },
  )
  // Only use the transport peer. Forwarding headers and request bodies cannot select a TV.
  const address = (remoteAddress || '').replace(/^::ffff:/, '')
  if (!isIPv4(address) || address.startsWith('127.')) throw unavailable()

  const devices = await loadDevices()
  validateDevices(devices)
  if (!devices.length) throw unavailable()

  const neighbors = await loadNeighbors(address)
  const macs = new Set(neighbors.filter((neighbor) =>
    neighbor.dst === address && MAC_PATTERN.test(neighbor.lladdr)
    && !neighbor.state?.some((state) => state === 'FAILED' || state === 'INCOMPLETE')
  ).map((neighbor) => neighbor.lladdr.toLowerCase()))
  if (macs.size !== 1) throw unavailable()

  const device = devices.find(({ mac }) => macs.has(mac.toLowerCase()))
  if (!device) throw unavailable()
  return { id: device.id, address, plexClientId: device.plexClientId }
}
