import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { transmissionRpc } from '../server/transmission.ts'
import { describeStorageIo, sampleStorageIo, TRANSMISSION_ACTIVITY_FIELDS } from '../server/transmission-diagnostics.ts'

test('measures I/O on the disk mounted at /storage across an RPC window', async () => {
  const mounts = '20 1 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n21 20 8:1 / /storage rw - ext4 /dev/sda1 rw'
  const otherDisk = '179 2 mmcblk0p2 999 0 0 0 999 0 0 0 0 0 0\n'
  const snapshot = (at: number, counters: string) => sampleStorageIo('/storage', {
    now: () => at,
    read: async (file) => file === '/proc/self/mountinfo' ? mounts : otherDisk + counters,
  })
  const before = await snapshot(1_000, '8 1 sda1 10 0 200 50 20 0 400 100 2 900 1000')
  const after = await snapshot(3_000, '8 1 sda1 20 0 4200 100 30 0 8400 180 4 2400 3000')
  assert.ok(after)

  assert.deepEqual(describeStorageIo(before, after), {
    device: 'sda1',
    intervalMs: 2_000,
    readBytesPerSecond: 1_024_000,
    writeBytesPerSecond: 2_048_000,
    readAwaitMs: 5,
    writeAwaitMs: 8,
    busyPercent: 75,
    requestsInFlight: 4,
  })
  assert.equal(describeStorageIo(after, before), null)
  assert.equal(describeStorageIo(before, { ...after, deviceId: '8:17' }), null)
  assert.equal(await sampleStorageIo('/storage', { read: async () => otherDisk }), null)
})

test('logs a timed-out RPC with the last full peer and speed sample', { timeout: 2_000 }, async ({ onTestFinished }) => {
  let failure: Error | undefined
  const { promise: warning, resolve: resolveLog } = Promise.withResolvers<[string, string]>()
  const warn = vi.spyOn(console, 'warn').mockImplementation((prefix, json) => resolveLog([prefix, json]))
  onTestFinished(() => { vi.restoreAllMocks() })
  const session = 'fixture-session-id'
  const fetchRpc = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, { body, headers } = {}) => {
    if (failure) throw failure
    if (new Headers(headers).get('X-Transmission-Session-Id') !== session) {
      return new Response(null, { status: 409, headers: { 'X-Transmission-Session-Id': session } })
    }
    assert.ok(typeof body === 'string')
    const request = JSON.parse(body)
    const torrents = request.arguments.ids
      ? [{ id: 7, status: 4, rateDownload: 0, peersConnected: 0, peersSendingToUs: 0 }]
      : [
        { id: 7, name: 'Private title', status: 4, rateDownload: 32_000_000, peersConnected: 4, peersSendingToUs: 2 },
        { id: 8, status: 6, rateDownload: 0, peersConnected: 5, peersSendingToUs: 0 },
      ]
    return Response.json({ result: 'success', arguments: { torrents } })
  })

  await transmissionRpc('torrent-get', { fields: TRANSMISSION_ACTIVITY_FIELDS })
  assert.deepEqual(fetchRpc.mock.calls.map(([, options]) => new Headers(options?.headers).get('X-Transmission-Session-Id')), [null, session])
  await transmissionRpc('torrent-get', { ids: [7], fields: TRANSMISSION_ACTIVITY_FIELDS })
  failure = new Error('Connection refused')
  await assert.rejects(transmissionRpc('session-get'), failure)
  assert.equal(warn.mock.calls.length, 0)

  failure = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  await assert.rejects(transmissionRpc('session-get'), { name: 'TimeoutError' })
  const [prefix, json] = await warning
  assert.match(prefix, /Transmission RPC timeout/)
  assert.doesNotMatch(json, /Private title/)
  const log = JSON.parse(json)
  assert.equal(log.method, 'session-get')
  assert.ok(Number.isFinite(Date.parse(log.at)))
  assert.ok(log.elapsedMs >= 0)
  assert.ok(log.transmission.ageMs >= 0)
  assert.ok(Object.hasOwn(log, 'disk'))
  assert.equal(log.transmission.downloadBytesPerSecond, 32_000_000)
  assert.equal(log.transmission.peerConnections, 9)
  assert.equal(log.transmission.sendingPeers, 2)
  assert.deepEqual(log.transmission.activeDownloads, [{
    id: 7, downloadBytesPerSecond: 32_000_000, peerConnections: 4, sendingPeers: 2,
  }])
})
