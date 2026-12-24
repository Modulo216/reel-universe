import assert from 'node:assert/strict'
import test from 'node:test'
import { playbackPairingFile, resolvePlaybackTv } from '../server/playback-devices.js'

const devices = [
  { id: 'c4', mac: '44:11:00:00:00:01', plexClientId: 'plex-c4' },
  { id: 'gx', mac: 'AC:11:00:00:00:02', plexClientId: 'plex-gx' },
]

test('follows the matching TV across DHCP changes without keeping its old address', async () => {
  const lease = new Map([['192.168.0.201', devices[1].mac.toLowerCase()]])
  const options = {
    loadDevices: async () => devices,
    loadNeighbors: async (address) => [{ dst: address, lladdr: lease.get(address), state: ['REACHABLE'] }],
  }
  const expected = { id: 'gx', address: '192.168.0.201', plexClientId: 'plex-gx' }
  assert.deepEqual(await resolvePlaybackTv('::ffff:192.168.0.201', options), expected)

  lease.set('192.168.0.241', lease.get('192.168.0.201'))
  lease.set('192.168.0.201', devices[0].mac)
  assert.deepEqual(await resolvePlaybackTv('192.168.0.241', options), { ...expected, address: '192.168.0.241' })
  assert.deepEqual(await resolvePlaybackTv('192.168.0.201', options), {
    id: 'c4', address: '192.168.0.201', plexClientId: 'plex-c4',
  })
})

test('rejects unknown, incomplete, and ambiguous TV neighbors', async () => {
  const address = '192.168.0.201'
  const entry = { dst: address, lladdr: devices[0].mac, state: ['REACHABLE'] }
  for (const neighbors of [
    [],
    [{ ...entry, lladdr: '12:34:56:78:90:ab' }],
    [{ ...entry, state: ['FAILED'] }],
    [entry, { ...entry, lladdr: devices[1].mac }],
  ]) {
    await assert.rejects(resolvePlaybackTv(address, {
      loadDevices: async () => devices,
      loadNeighbors: async () => neighbors,
    }), { statusCode: 403 })
  }
})

test('rejects shared Plex clients and gives each TV a separate pairing file', async () => {
  await assert.rejects(resolvePlaybackTv('192.168.0.201', {
    loadDevices: async () => [devices[0], { ...devices[1], plexClientId: devices[0].plexClientId }],
  }), /duplicate device/)
  assert.match(playbackPairingFile('c4').pathname, /\/config\/playback-c4\.key$/)
  assert.match(playbackPairingFile('gx').pathname, /\/config\/playback-gx\.key$/)
  assert.throws(() => playbackPairingFile('../gx'), /Invalid playback TV ID/)
})
