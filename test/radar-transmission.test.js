import assert from 'node:assert/strict'
import test from 'node:test'
import { findMovieLibraryMatches } from '../server/movie-library.js'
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
    findMatches: async () => [],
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

test('finds similar library titles across release naming and nested folders', async () => {
  const listing = {
    '/movies': [
      ['Spíder-Man: No Way Home (2021)', true],
      ['Spider-Man No Way Home 2012 1080p.mkv', false],
      ['Spider-Man No Way Home 2.mkv', false],
      ['Spider-Man No Way Home-trailer.mp4', false],
      ['Spider-Man No Way Home Extended Cut.mkv', false],
    ],
    '/movies/Spíder-Man: No Way Home (2021)': [['movie.mp4', false]],
  }
  const result = await findMovieLibraryMatches('SpiderMan.No.Way.Home.2021.2160p.BluRay', {
    movieDir: '/movies',
    readDirectory: async (directory) => listing[directory].map(([name, isFolder]) => ({
      name,
      isDirectory: () => isFolder,
      isFile: () => !isFolder,
    })),
  })
  assert.deepEqual(new Set(result), new Set(['Spíder-Man: No Way Home (2021)', 'Spider-Man No Way Home Extended Cut']))
})
