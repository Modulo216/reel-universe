import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import { config } from '../server/config.ts'
import { fetchPlexPoster } from '../server/plex-playback.ts'
import { getLibraryItems, getRadarLibraryMatches, indexPlexMedia, resolveRadarMoviePlayback } from '../server/relay.js'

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

test('Radar can play the exact duplicate file without a Transmission entry', async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'reel-movie-match-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const movieDir = path.join(root, 'Movies')
  const filename = 'Movie.mkv'
  const theatrical = path.join(movieDir, 'Theatrical', filename)
  const extended = path.join(movieDir, 'Extended', filename)
  const outside = path.join(root, filename)
  for (const file of [theatrical, extended, outside]) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
  }

  const { matches, playbackMatches } = await getRadarLibraryMatches('Movie', { movieDir })
  assert.deepEqual(matches, [filename])
  assert.deepEqual(playbackMatches.map(({ folder }) => folder), ['Extended', 'Theatrical'])
  assert.notEqual(playbackMatches[0].id, playbackMatches[1].id)
  assert.ok(!JSON.stringify(playbackMatches).includes(root))

  const indexedPaths = new Map()
  indexPlexMedia(indexedPaths, [{
    title: 'Movie', ratingKey: '123', Media: [
      { Part: [{ file: theatrical }] },
      { Part: [{ file: extended }] },
      { Part: [{ file: outside }] },
    ],
  }])
  const getPlex = async ({ force }) => {
    assert.equal(force, true)
    return { online: true, indexedPaths }
  }
  const deps = { movieDir, getPlex }
  const media = await resolveRadarMoviePlayback(playbackMatches[0].id, deps)
  assert.equal(media.ratingKey, '123')
  assert.equal(media.mediaIndex, 1)

  const broader = await getRadarLibraryMatches('Movie', { movieDir: root })
  const outsideMatch = broader.playbackMatches.find(({ folder }) => folder === 'Movies')
  await assert.rejects(resolveRadarMoviePlayback(outsideMatch.id, deps), { statusCode: 409 })

  await rm(extended)
  await assert.rejects(resolveRadarMoviePlayback(playbackMatches[0].id, deps), { statusCode: 404 })
})

test('preserves Plex version indexes and marks offsets unknown after a malformed part', () => {
  const indexedPaths = new Map()
  indexPlexMedia(indexedPaths, {
    ratingKey: 123,
    Media: [
      null,
      { Part: [
        { file: '/media/first.mkv', duration: '30' },
        { file: '/media/second.mkv', duration: 10 },
        false,
        { file: '/media/last.mkv' },
      ] },
    ],
  })
  assert.deepEqual([...indexedPaths.values()].map(({ ratingKey, mediaIndex, offset }) => [ratingKey, mediaIndex, offset]), [
    ['123', 1, 0], ['123', 1, 30], ['123', 1, null],
  ])
})

test('requests only Plex thumbnail paths and keeps the token in the upstream header', async () => {
  const thumbnail = '/library/metadata/789/thumb/1715112705'
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const poster = await fetchPlexPoster(thumbnail, {
    readToken: async () => 'private-plex-token',
    fetchImpl: async (url, options) => {
      assert.equal(url.origin, config.plexApiUrl.origin)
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
