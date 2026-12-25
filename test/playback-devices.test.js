import assert from 'node:assert/strict'
import test from 'node:test'
import { playbackPairingFile, resolvePlaybackDestination } from '../server/playback-devices.js'

const devices = [
  { id: 'c4', mac: '44:11:00:00:00:01', plexClientId: 'plex-c4' },
  { id: 'gx', mac: 'AC:11:00:00:00:02', plexClientId: 'plex-gx' },
]

test('follows the matching TV across DHCP changes without keeping its old address', async () => {
  const lease = new Map([['192.168.0.201', devices[1].mac.toLowerCase()]])
  const options = {
    loadDevices: async () => devices,
    loadNeighbors: async (address) => [{ dst: address, lladdr: lease.get(address), state: ['REACHABLE'] }],
    discoverAddresses: () => assert.fail('Direct TV playback does not use discovery'),
  }
  const expected = { id: 'gx', address: '192.168.0.201', plexClientId: 'plex-gx' }
  assert.deepEqual(await resolvePlaybackDestination('::ffff:192.168.0.201', options), { tv: expected })

  lease.set('192.168.0.241', lease.get('192.168.0.201'))
  lease.set('192.168.0.201', devices[0].mac)
  assert.deepEqual(await resolvePlaybackDestination('192.168.0.241', options), { tv: { ...expected, address: '192.168.0.241' } })
  assert.deepEqual(await resolvePlaybackDestination('192.168.0.201', options), {
    tv: { id: 'c4', address: '192.168.0.201', plexClientId: 'plex-c4' },
  })
  await assert.rejects(resolvePlaybackDestination('192.168.0.201', { ...options, tvId: 'gx' }), { statusCode: 403 })
})

test('offers the configured TV choices when the browser cannot be identified as a TV', async () => {
  const address = '192.168.0.201'
  const entry = { dst: address, lladdr: devices[0].mac, state: ['REACHABLE'] }
  for (const neighbors of [
    [],
    [{ ...entry, lladdr: '12:34:56:78:90:ab' }],
    [{ ...entry, state: ['FAILED'] }],
    [entry, { ...entry, lladdr: devices[1].mac }],
  ]) {
    assert.deepEqual(await resolvePlaybackDestination(address, {
      loadDevices: async () => devices,
      loadNeighbors: async () => neighbors,
      discoverAddresses: () => assert.fail('Listing choices does not use discovery'),
    }), { tvs: [{ id: 'c4', label: 'Living Room C4' }, { id: 'gx', label: 'Rec Room GX' }] })
  }
})

test('finds the chosen TV at its current DHCP address and checks its MAC', async () => {
  const gx = { dst: '192.168.0.241', lladdr: devices[1].mac, state: ['STALE'] }
  const options = {
    tvId: 'gx',
    loadDevices: async () => devices,
    loadNeighbors: async (address) => address ? [] : [
      { ...gx, dst: '192.168.0.201' },
      { dst: '192.168.0.213', lladdr: devices[0].mac, state: ['REACHABLE'] },
      gx,
    ],
    discoverAddresses: async () => new Set(['192.168.0.213', gx.dst]),
  }
  assert.deepEqual(await resolvePlaybackDestination('192.168.0.140', options), {
    tv: { id: 'gx', address: gx.dst, plexClientId: 'plex-gx' },
  })

  // A cached old address alone cannot authorize a handoff.
  await assert.rejects(resolvePlaybackDestination('192.168.0.140', {
    ...options, discoverAddresses: async () => new Set(['192.168.0.213']),
  }), { statusCode: 503 })
  await assert.rejects(resolvePlaybackDestination('192.168.0.140', { ...options, tvId: 'unknown' }), { statusCode: 404 })
  await assert.rejects(resolvePlaybackDestination('192.168.0.140', { ...options, tvId: '192.168.0.241' }), { statusCode: 400 })
})

test('rejects shared Plex clients and gives each TV a separate pairing file', async () => {
  await assert.rejects(resolvePlaybackDestination('192.168.0.201', {
    loadDevices: async () => [devices[0], { ...devices[1], plexClientId: devices[0].plexClientId }],
  }), /duplicate device/)
  assert.match(playbackPairingFile('c4').pathname, /\/config\/playback-c4\.key$/)
  assert.match(playbackPairingFile('gx').pathname, /\/config\/playback-gx\.key$/)
  assert.throws(() => playbackPairingFile('../gx'), /Invalid playback TV ID/)
})
