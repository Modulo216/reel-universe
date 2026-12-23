import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchPlexPoster } from '../server/plex-playback.js'
import { getLibraryItems, indexPlexMedia } from '../server/relay.js'

test('Reel Library lists complete seeding files newest first and resolves Plex versions by path', async () => {
  const olderHash = 'a'.repeat(40)
  const newerHash = 'b'.repeat(40)
  const file = (name, bytesCompleted = 1000) => ({ name, length: 1000, bytesCompleted })
  const torr = (hashString, doneDate, files, status = 6, percentDone = 1) => ({
    hashString, name: 'Download', doneDate, files, status, percentDone,
  })
  const torrents = [
    torr(olderHash, 10, [file('older.mkv')]),
    torr(newerHash, 20, [file('edition.mkv'), file('partial.mkv', 200), file('unpromoted.mkv')]),
    torr('c'.repeat(40), 30, [file('paused.mkv')], 0),
    torr('d'.repeat(40), 40, [file('queued.mkv')], 5),
    torr('e'.repeat(40), 50, [file('active.mkv')], 4, 0.9),
  ]
  const indexedPaths = new Map()
  indexPlexMedia(indexedPaths, [{
    title: 'Movie', year: 2025, ratingKey: '789', thumb: '/library/metadata/789/thumb/1715112705',
    Media: [
      { Part: [{ file: '/storage/movies/different-version.mkv' }] },
      { Part: [{ file: '/storage/movies/edition.mkv' }] },
    ],
  }])
  const deps = {
    rpc: async () => ({ torrents }),
    getPlex: async () => ({ online: true, indexedPaths }),
    inspectFile: async (_torrent, video) => ({
      state: video.name === 'unpromoted.mkv' ? 'ready' : 'promoted',
      name: video.name,
      size: video.length,
      _source: `/storage/torrents/complete/${video.name}`,
      _destination: `/storage/movies/${video.name}`,
    }),
    verifyFile: async () => ({ state: 'verified', summary: '1080p · HEVC 10-bit' }),
  }
  const { items, posterPaths } = await getLibraryItems(deps)
  assert.deepEqual(items.map((item) => item.id), [`${newerHash}:0`, `${newerHash}:2`, `${olderHash}:0`])
  assert.deepEqual(items.map((item) => item.playStatus), ['ready', 'unpromoted', 'indexing'])
  assert.equal(items[0].title, 'Movie')
  assert.equal(items[0].verification.state, 'verified')
  assert.ok(!Object.hasOwn(items[0], 'media'))
  assert.match(items[0].posterUrl, /^\/api\/library\/posters\/[a-f0-9]{24}$/)
  assert.equal(posterPaths.get(items[0].posterUrl.split('/').at(-1)), '/library/metadata/789/thumb/1715112705')
  assert.equal(items[1].posterUrl, undefined)
  assert.equal(items[2].posterUrl, undefined)

  const { items: [chosen] } = await getLibraryItems({ ...deps, hash: newerHash, fileIndex: 0 })
  assert.equal(chosen.media.ratingKey, '789')
  assert.equal(chosen.media.mediaIndex, 1)
  assert.deepEqual((await getLibraryItems({ ...deps, hash: 'c'.repeat(40), fileIndex: 0 })).items, [])
})

test('requests only Plex thumbnail paths and keeps the token in the upstream header', async () => {
  const thumbnail = '/library/metadata/789/thumb/1715112705'
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const poster = await fetchPlexPoster(thumbnail, {
    readToken: async () => 'private-plex-token',
    fetchImpl: async (url, options) => {
      assert.equal(url.origin, 'http://127.0.0.1:32400')
      assert.equal(url.pathname, '/photo/:/transcode')
      assert.equal(url.searchParams.get('url'), thumbnail)
      assert.equal(url.searchParams.get('width'), '400')
      assert.ok(!url.href.includes('private-plex-token'))
      assert.equal(options.headers['X-Plex-Token'], 'private-plex-token')
      assert.equal(options.redirect, 'error')
      return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
    },
  })
  assert.deepEqual(poster, bytes)

  await assert.rejects(fetchPlexPoster('https://example.test/poster.jpg', {
    fetchImpl: () => assert.fail('An external URL must never be requested'),
  }), { statusCode: 404 })
  await assert.rejects(fetchPlexPoster(thumbnail, {
    readToken: async () => 'private-plex-token',
    fetchImpl: async () => new Response('unexpected body', { headers: { 'Content-Type': 'text/html' } }),
  }), { statusCode: 502 })
})
