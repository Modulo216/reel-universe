import assert from 'node:assert/strict'
import { test } from 'vitest'
import { discoverPlaybackTvs, playbackPairingFile, resolvePlaybackDestination } from '../server/playback-devices.ts'

const devices = [
  { id: 'living-room', label: 'Living Room', mac: '44:11:00:00:00:01', plexClientId: 'plex-living-room' },
  { id: 'den', mac: 'AC:11:00:00:00:02', plexClientId: 'plex-den' },
]

test('enrollment joins discovered LG TVs to Plex and skips ambiguous matches', async () => {
  const clients = [
    { host: '192.0.2.1', name: 'Living room', machineIdentifier: 'Plex-LG-1' },
    { address: '192.0.2.1', product: 'Plex Web', machineIdentifier: 'browser-1' },
    { address: '192.0.2.2', machineIdentifier: 'ambiguous-a' },
    { address: '192.0.2.2', machineIdentifier: 'ambiguous-b' },
    { address: '192.0.2.3', machineIdentifier: 'shared-identifier' },
    { address: '192.0.2.4', machineIdentifier: 'shared-identifier' },
    { address: '192.0.2.5', machineIdentifier: 'not-an-lg' },
  ]
  const neighbors = [
    { dst: '192.0.2.3', lladdr: '02:00:00:00:00:03', state: ['STALE'] },
    { dst: '192.0.2.4', lladdr: '02:00:00:00:00:04', state: ['REACHABLE'] },
  ]
  const refreshed: string[] = []
  assert.deepEqual(await discoverPlaybackTvs(clients, {
    discoverAddresses: async () => new Set(['192.0.2.1', '192.0.2.2', '192.0.2.3', '192.0.2.4']),
    loadNeighbors: async () => neighbors.slice(),
    refreshAddress: async (address) => {
      refreshed.push(address)
      neighbors.push({ dst: address, lladdr: 'AC:11:00:00:00:01', state: ['REACHABLE'] })
    },
  }), [{ name: 'Living room', address: '192.0.2.1', mac: 'ac:11:00:00:00:01', plexClientId: 'Plex-LG-1' }])
  assert.deepEqual(refreshed, ['192.0.2.1'])
})

test('follows the matching TV across DHCP changes without keeping its old address', async () => {
  const denMac = devices[1].mac.toLowerCase()
  const lease = new Map([['192.0.2.201', denMac]])
  const options = {
    loadDevices: async () => devices,
    loadNeighbors: async (address?: string) => address ? [{ dst: address, lladdr: lease.get(address), state: ['REACHABLE'] }] : [],
    discoverAddresses: () => assert.fail('Direct TV playback does not use discovery'),
  }
  const expected = { id: 'den', address: '192.0.2.201', plexClientId: 'plex-den' }
  assert.deepEqual(await resolvePlaybackDestination('::ffff:192.0.2.201', options), { tv: expected })

  lease.set('192.0.2.241', denMac)
  lease.set('192.0.2.201', devices[0].mac)
  assert.deepEqual(await resolvePlaybackDestination('192.0.2.241', options), { tv: { ...expected, address: '192.0.2.241' } })
  assert.deepEqual(await resolvePlaybackDestination('192.0.2.201', options), {
    tv: { id: 'living-room', address: '192.0.2.201', plexClientId: 'plex-living-room' },
  })
  await assert.rejects(resolvePlaybackDestination('192.0.2.201', { ...options, tvId: 'den' }), { statusCode: 403 })
})

test('offers the configured TV choices when the browser cannot be identified as a TV', async () => {
  const address = '192.0.2.201'
  const entry = { dst: address, lladdr: devices[0].mac, state: ['REACHABLE'] }
  for (const neighbors of [
    [],
    [{ ...entry, lladdr: '12:34:56:78:90:ab' }],
    [{ ...entry, state: ['FAILED'] }],
    [{ ...entry, state: 'REACHABLE' }],
    [entry, { ...entry, lladdr: devices[1].mac }],
  ]) {
    assert.deepEqual(await resolvePlaybackDestination(address, {
      loadDevices: async () => devices,
      loadNeighbors: async () => neighbors,
      discoverAddresses: () => assert.fail('Listing choices does not use discovery'),
    }), { tvs: [{ id: 'living-room', label: 'living-room' }, { id: 'den', label: 'den' }] })
  }
})

test('finds the chosen TV at its current DHCP address and checks its MAC', async () => {
  const den = { dst: '192.0.2.241', lladdr: devices[1].mac, state: ['STALE'] }
  const options = {
    tvId: 'den',
    loadDevices: async () => devices,
    loadNeighbors: async (address?: string) => address ? [] : [
      { ...den, dst: '192.0.2.201' },
      { dst: '192.0.2.213', lladdr: devices[0].mac, state: ['REACHABLE'] },
      den,
    ],
    discoverAddresses: async () => new Set(['192.0.2.213', den.dst]),
  }
  assert.deepEqual(await resolvePlaybackDestination('192.0.2.140', options), {
    tv: { id: 'den', address: den.dst, plexClientId: 'plex-den' },
  })

  // A cached old address alone cannot authorize a handoff.
  await assert.rejects(resolvePlaybackDestination('192.0.2.140', {
    ...options, discoverAddresses: async () => new Set(['192.0.2.213']),
  }), { statusCode: 503 })
  await assert.rejects(resolvePlaybackDestination('192.0.2.140', { ...options, tvId: 'unknown' }), { statusCode: 404 })
  await assert.rejects(resolvePlaybackDestination('192.0.2.140', { ...options, tvId: '192.0.2.241' }), { statusCode: 400 })
})

test('rejects shared Plex clients and gives each TV a separate pairing file', async () => {
  await assert.rejects(resolvePlaybackDestination('192.0.2.201', {
    loadDevices: async () => [devices[0], { ...devices[1], plexClientId: devices[0].plexClientId }],
  }), /duplicate device/)
  assert.match(playbackPairingFile('living-room').pathname, /\/config\/playback-living-room\.key$/)
  assert.match(playbackPairingFile('den').pathname, /\/config\/playback-den\.key$/)
  assert.throws(() => playbackPairingFile('../den'), /Invalid playback TV ID/)
})
