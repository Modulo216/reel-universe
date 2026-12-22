import assert from 'node:assert/strict'
import test from 'node:test'
import { addRadarTorrent, downloadTorrentMetainfo } from '../server/radar-transmission.js'

const source = {
  sourceUrl: 'https://iptorrents.com/download/example',
  title: 'Example Release',
}
const torrentBytes = new TextEncoder().encode('d4:infod4:name7:exampleee')

function torrentResponse() {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => torrentBytes.buffer,
  }
}

test('downloads approved IPTorrents metainfo', async () => {
  const metainfo = await downloadTorrentMetainfo(source.sourceUrl, {
    fetchImpl: async (url, options) => {
      assert.equal(url.toString(), source.sourceUrl)
      assert.equal(options.redirect, 'error')
      return torrentResponse()
    },
  })
  assert.equal(metainfo, Buffer.from(torrentBytes).toString('base64'))
})

test('rejects torrent sources outside IPTorrents', async () => {
  await assert.rejects(
    downloadTorrentMetainfo('https://example.com/file.torrent'),
    /not an approved IPTorrents URL/,
  )
})

test('adds metainfo to Transmission with the configured destination and starts it', async () => {
  let rpcCall
  const result = await addRadarTorrent(source, {
    fetchImpl: async () => torrentResponse(),
    rpc: async (method, args) => {
      rpcCall = { method, args }
      return {
        'torrent-added': { id: 42, name: source.title, hashString: 'abc123' },
      }
    },
  })

  assert.equal(rpcCall.method, 'torrent-add')
  assert.equal(rpcCall.args['download-dir'], '/storage/torrents/complete')
  assert.equal(rpcCall.args.paused, false)
  assert.equal(rpcCall.args.metainfo, Buffer.from(torrentBytes).toString('base64'))
  assert.deepEqual(result, {
    status: 'added',
    torrent: { id: 42, name: source.title, hashString: 'abc123' },
  })
})

test('reports duplicate torrents without treating them as an error', async () => {
  const result = await addRadarTorrent(source, {
    fetchImpl: async () => torrentResponse(),
    rpc: async () => ({
      'torrent-duplicate': { id: 7, name: source.title, hashString: 'duplicate' },
    }),
  })
  assert.equal(result.status, 'duplicate')
  assert.equal(result.torrent.id, 7)
})
