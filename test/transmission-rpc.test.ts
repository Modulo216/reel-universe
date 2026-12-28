import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { transmissionRpc } from '../server/transmission.ts'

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
