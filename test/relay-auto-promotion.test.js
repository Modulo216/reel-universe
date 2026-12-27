import assert from 'node:assert/strict'
import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import { verifyMediaFile } from '../server/media-verification.js'
import { getRelayTorrents, isPromotionHardLink, settleCompletedTorrentFiles } from '../server/relay.js'

test('only treats a distinct regular hard link as a preserved promotion', async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'reel-promotion-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source.mkv')
  const hardLink = path.join(root, 'hard.mkv')
  const softLink = path.join(root, 'soft.mkv')
  const aliasedDirectory = path.join(root, 'aliased')
  const movieDirectory = path.join(root, 'movies')
  const movie = path.join(movieDirectory, 'movie.mkv')
  await writeFile(source, 'media fixture')
  await mkdir(movieDirectory)
  await Promise.all([
    link(source, hardLink),
    link(source, movie),
    symlink(source, softLink),
    symlink(movieDirectory, aliasedDirectory),
  ])

  assert.equal(await isPromotionHardLink(source, hardLink), true)
  assert.equal(await isPromotionHardLink(source, softLink, await lstat(softLink)), false)
  assert.equal(await isPromotionHardLink(source, source), false)
  assert.equal(await isPromotionHardLink(source, path.join(aliasedDirectory, 'movie.mkv')), false)
})

test('Relay shares the in-flight background link and gets the final file state', async () => {
  const torrent = { id: 1, percentDone: 1, files: ['linked.mkv', 'new.mkv', 'notes.txt'] }
  const linked = new Set(['linked.mkv'])
  const promoted = []
  const linkStarted = Promise.withResolvers()
  const finishLink = Promise.withResolvers()
  const deps = {
    inspectFile: async (_torrent, name) => name.endsWith('.mkv') ? {
      state: linked.has(name) ? 'promoted' : 'ready', size: 100, bytesCompleted: 100, _source: name,
    } : null,
    verifyFile: async () => ({ state: 'compatible' }),
    prepareDestination: async () => {},
    promoteFile: async (file) => {
      linkStarted.resolve()
      await finishLink.promise
      promoted.push(file._source)
      linked.add(file._source)
      return { state: 'promoted', index: 1 }
    },
  }
  const background = settleCompletedTorrentFiles(torrent, deps)
  await linkStarted.promise
  const relay = settleCompletedTorrentFiles(torrent, deps)
  finishLink.resolve()

  const [backgroundResult, relayResult] = await Promise.all([background, relay])
  assert.deepEqual(promoted, ['new.mkv'])
  for (const { files } of [backgroundResult, relayResult]) {
    assert.deepEqual(files.map((file) => file.state), ['promoted', 'promoted'])
  }
  assert.equal((await settleCompletedTorrentFiles(torrent, deps)).files[1].state, 'promoted')
  assert.deepEqual(promoted, ['new.mkv'])
})

test('promotes both compatible and Verified files and leaves review and unavailable files manual', async () => {
  const names = ['verified.mkv', 'compatible.mkv', 'review.mkv', 'unavailable.mkv']
  const promoted = new Set()
  const deps = {
    inspectFile: async (_torrent, name, index) => ({
      index, state: promoted.has(name) ? 'promoted' : 'ready', size: 100, bytesCompleted: 100, _source: name,
    }),
    verifyFile: async (name) => ({ state: name.replace('.mkv', '') }),
    prepareDestination: async () => {},
    promoteFile: async (file) => {
      promoted.add(file._source)
      return { state: 'promoted', index: file.index }
    },
  }
  const { files } = await settleCompletedTorrentFiles({ id: 2, percentDone: 1, files: names }, deps)
  assert.deepEqual([...promoted], ['verified.mkv', 'compatible.mkv'])
  assert.deepEqual(files.map((file) => file.state), ['promoted', 'promoted', 'ready', 'ready'])
})

test('retries a timed-out probe on the next scan and promotes the unchanged file', async () => {
  const name = 'timeout-recovery.mkv'
  const torrent = { id: 9, percentDone: 1, leftUntilDone: 0, files: [name] }
  let attempts = 0
  let linked = false
  const verifyFile = (filePath) => verifyMediaFile(filePath, {
    fileStat: async () => ({ size: 123, mtimeMs: 456 }),
    probe: async () => {
      attempts += 1
      if (attempts === 1) {
        throw Object.assign(new Error('Probe timed out'), { killed: true, signal: 'SIGTERM', code: null })
      }
      return { streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
        { codec_type: 'audio', codec_name: 'aac', channels: 2 },
      ] }
    },
  })
  const deps = {
    inspectFile: async () => ({
      state: linked ? 'promoted' : 'ready', size: 123, bytesCompleted: 123, _source: name,
    }),
    verifyFile,
    prepareDestination: async () => {},
    promoteFile: async () => {
      linked = true
      return { state: 'promoted', index: 0 }
    },
  }

  const firstScan = await settleCompletedTorrentFiles(torrent, deps)
  assert.equal(firstScan.files[0].state, 'ready')
  assert.equal(attempts, 1)

  const nextScan = await settleCompletedTorrentFiles(torrent, deps)
  assert.equal(nextScan.files[0].state, 'promoted')
  assert.equal((await verifyFile(name)).state, 'compatible')
  assert.equal(attempts, 2)
})

test('waits for Transmission and the file to both report completion', async () => {
  const deps = {
    inspectFile: async () => ({ state: 'ready', size: 100, bytesCompleted: 99 }),
    verifyFile: () => assert.fail('Unexpected verification of an incomplete file'),
  }
  const files = ['movie.mkv']
  assert.deepEqual(await settleCompletedTorrentFiles({ id: 3, percentDone: 0.999999, files }, deps), { files: [] })
  assert.deepEqual(await settleCompletedTorrentFiles({ id: 4, percentDone: 1, leftUntilDone: 1, files }, deps), { files: [] })
  const result = await settleCompletedTorrentFiles({ id: 5, percentDone: 1, leftUntilDone: 0, files }, deps)
  assert.equal(result.files[0].state, 'ready')
})

test('Relay checks the Plex index after promotion and returns the appropriate sync state', async () => {
  const syncedPath = '/storage/movies/synced.mkv'
  const waitingPath = '/storage/movies/waiting.mkv'
  const inspected = []
  const { torrents, downloads } = await getRelayTorrents(undefined, {
    rpc: async () => ({ torrents: [
      { id: 6, percentDone: 1, destination: syncedPath },
      { id: 7, percentDone: 1, destination: waitingPath },
      { id: 8, percentDone: 0.5 },
    ] }),
    settleFiles: async (torrent) => {
      await new Promise((resolve) => setImmediate(resolve))
      inspected.push(torrent.id)
      return { files: [{ state: 'promoted', destination: torrent.destination }] }
    },
    getPlex: async () => {
      assert.deepEqual(inspected, [6, 7])
      return { online: true, indexedPaths: new Map([[syncedPath, {}]]) }
    },
  })
  assert.deepEqual(torrents.map(({ promotionState, plexSyncState }) => [promotionState, plexSyncState]), [
    ['promoted', 'indexed'],
    ['promoted', 'pending'],
  ])
  assert.deepEqual(downloads.map(({ id }) => id), [8])
})
