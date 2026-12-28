import assert from 'node:assert/strict'
import { test } from 'vitest'
import { config } from '../server/config.ts'
import { addRadarTorrent } from '../server/radar-transmission.ts'

const source = {
  sourceUrl: 'https://iptorrents.com/download/example',
  title: 'Example Release',
}
const torrentBytes = Buffer.from('d4:infod6:lengthi1e4:name7:example12:piece lengthi16384e6:pieces20:01234567890123456789ee')

function torrentResponse() {
  return new Response(torrentBytes, { headers: { 'Content-Type': 'application/x-bittorrent' } })
}

test('rejects torrent sources outside IPTorrents before fetching or contacting Transmission', async () => {
  await assert.rejects(addRadarTorrent({ ...source, sourceUrl: 'https://example.com/file.torrent' }, {
    findMatches: async () => [],
    fetchImpl: () => assert.fail('Fetched metainfo from an unapproved host'),
    rpc: () => assert.fail('Contacted Transmission with an unapproved source'),
  }), { statusCode: 400, message: /not an approved IPTorrents URL/ })
})

test('fetches approved metainfo and starts the torrent in the configured destination', async () => {
  const requests: { url: string; redirect?: RequestInit['redirect'] }[] = []
  let rpcCall
  const result = await addRadarTorrent(source, {
    findMatches: async () => [],
    fetchImpl: async (url, { redirect } = {}) => {
      assert.ok(url instanceof URL)
      requests.push({ url: url.href, redirect })
      return torrentResponse()
    },
    rpc: async (method, args) => {
      rpcCall = { method, args }
      return {
        'torrent-added': { id: 42, name: source.title, hashString: 'abc123' },
      }
    },
  })

  assert.deepEqual(requests, [{ url: source.sourceUrl, redirect: 'error' }])
  assert.deepEqual(rpcCall, {
    method: 'torrent-add',
    args: { 'download-dir': config.downloadDir, paused: false, metainfo: torrentBytes.toString('base64') },
  })
  assert.deepEqual(result, {
    status: 'added',
    torrent: { id: 42, name: source.title, hashString: 'abc123' },
  })
})

test('reports duplicate torrents without treating them as an error', async () => {
  const result = await addRadarTorrent(source, {
    findMatches: async () => [],
    fetchImpl: async () => torrentResponse(),
    rpc: async () => ({
      'torrent-duplicate': { id: 7, name: source.title, hashString: 'duplicate' },
    }),
  })
  assert.equal(result.status, 'duplicate')
  assert.equal(result.torrent.id, 7)
})

test('checks the library before downloading metainfo or contacting Transmission', async () => {
  const result = await addRadarTorrent(source, {
    findMatches: async (title) => {
      assert.equal(title, source.title)
      return ['Example Release (2025)']
    },
    fetchImpl: () => assert.fail('Downloaded metainfo before confirmation'),
    rpc: () => assert.fail('Contacted Transmission before confirmation'),
  })
  assert.deepEqual(result, { status: 'library-match', matches: ['Example Release (2025)'] })
})

test('adds the release when the user explicitly confirms a possible duplicate', async () => {
  const result = await addRadarTorrent(source, {
    allowLibraryDuplicate: true,
    findMatches: () => assert.fail('Repeated the library scan after confirmation'),
    fetchImpl: async () => torrentResponse(),
    rpc: async () => ({ 'torrent-added': { id: 42 } }),
  })
  assert.equal(result.status, 'added')
})

test('does not add a release when the library check fails', async () => {
  await assert.rejects(addRadarTorrent(source, {
    findMatches: async () => { throw new Error('read failed') },
    fetchImpl: () => assert.fail('Downloaded metainfo without checking the library'),
    rpc: () => assert.fail('Contacted Transmission without checking the library'),
  }), { statusCode: 503 })
})
