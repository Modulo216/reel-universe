import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { getTransmissionTransferTotals, transmissionRpc } from '../server/transmission.ts'

test('decodes the fields used by each Transmission method', async ({ onTestFinished }) => {
  const mockedFetch = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => mockedFetch.mockRestore())
  const complete = (args: unknown) => Response.json({ result: 'success', arguments: args })
  mockedFetch
    .mockResolvedValueOnce(complete({ version: '4.1.5', downloadDir: '/fixture' }))
    .mockResolvedValueOnce(complete({
      torrents: [{ id: 7, percentDone: 0.5, eta: -2, unexpectedField: 'ignored' }],
    }))
    .mockResolvedValueOnce(complete({ 'torrent-duplicate': { id: 7 } }))
    .mockResolvedValueOnce(Response.json({ result: 'success' }))
    .mockResolvedValueOnce(Response.json({ result: 'success' }))
    .mockResolvedValueOnce(Response.json({ result: 'success' }))

  assert.deepEqual(await transmissionRpc('session-get'), { version: '4.1.5' })
  assert.deepEqual(await transmissionRpc('torrent-get', { fields: ['id', 'percentDone', 'eta'] }), {
    torrents: [{ id: 7, percentDone: 0.5, eta: -2 }],
  })
  assert.deepEqual(await transmissionRpc('torrent-add', {
    metainfo: 'fixture', 'download-dir': '/fixture', paused: false,
  }), { 'torrent-duplicate': { id: 7 } })
  assert.deepEqual(await transmissionRpc('torrent-remove', {
    ids: ['a'.repeat(40)], 'delete-local-data': true,
  }), {})
  const ids = ['b'.repeat(40)] as const
  for (const method of ['torrent-stop', 'torrent-start'] as const) {
    assert.deepEqual(await transmissionRpc(method, { ids }), {})
    assert.deepEqual(JSON.parse(String(mockedFetch.mock.lastCall?.[1]?.body)), { method, arguments: { ids } })
  }
})

test('rejects malformed envelopes and torrent records without reporting a successful empty list', async ({ onTestFinished }) => {
  const mockedFetch = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => mockedFetch.mockRestore())
  mockedFetch
    .mockResolvedValueOnce(Response.json({ arguments: { torrents: [] } }))
    .mockResolvedValueOnce(Response.json({ result: 'success', arguments: {} }))
    .mockResolvedValueOnce(Response.json({
      result: 'success',
      arguments: { torrents: [{ id: 7, files: [{ name: 'fixture.mkv', length: '400', bytesCompleted: 400 }] }] },
    }))

  const args = { fields: ['id', 'files'] } as const
  await assert.rejects(transmissionRpc('torrent-get', args), { message: 'Transmission returned an invalid RPC response.' })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(transmissionRpc('torrent-get', args), { message: 'Transmission returned invalid data for torrent-get.' })
  }
})

test('reads only the cumulative transfer counters and reports unavailable totals without treating them as zero', async ({ onTestFinished }) => {
  const mockedFetch = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => mockedFetch.mockRestore())
  mockedFetch
    .mockResolvedValueOnce(Response.json({ result: 'success', arguments: {
      'current-stats': { uploadedBytes: 3, downloadedBytes: 4 },
      'cumulative-stats': { uploadedBytes: 0, downloadedBytes: 421_940_000_000, secondsActive: 800 },
    } }))
    .mockResolvedValueOnce(Response.json({ result: 'success', arguments: {
      'current-stats': { uploadedBytes: 3, downloadedBytes: 4 },
    } }))

  assert.deepEqual(await getTransmissionTransferTotals(), { uploadedBytes: 0, downloadedBytes: 421_940_000_000 })
  const body = mockedFetch.mock.calls[0][1]?.body
  assert.ok(typeof body === 'string')
  assert.deepEqual(JSON.parse(body), { method: 'session-stats', arguments: {} })
  assert.equal(await getTransmissionTransferTotals(), null)
})
