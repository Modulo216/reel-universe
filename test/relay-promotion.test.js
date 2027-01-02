import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, vi } from 'vitest'

const originalHash = 'a'.repeat(40)
const replacementHash = 'b'.repeat(40)
const fileSize = 350 * 1024 * 1024

async function promotionFixture(onTestFinished) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'reel-manual-promotion-'))
  const movies = path.join(root, 'movies')
  const downloads = path.join(root, 'downloads')
  vi.stubEnv('REEL_STORAGE_ROOT', root)
  vi.stubEnv('REEL_MOVIE_DIR', movies)
  vi.stubEnv('REEL_DOWNLOAD_DIR', downloads)
  vi.resetModules()
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(downloads)
  const { promoteSelectedFiles } = await import('../server/relay-promotion.ts')

  async function completedTorrent(id, hashString, filenames) {
    for (const name of filenames) await writeFile(path.join(downloads, name), name)
    return {
      id, hashString, percentDone: 1, leftUntilDone: 0, downloadDir: downloads,
      files: filenames.map((name) => ({ name, length: fileSize, bytesCompleted: fileSize })),
    }
  }

  function promote(hashString, fileIndexes, torrents) {
    return promoteSelectedFiles(hashString, fileIndexes, {
      getMount: async () => ({ mounted: true }),
      rpc: async (method, args) => {
        assert.equal(method, 'torrent-get')
        assert.deepEqual(args.ids, [hashString.toLowerCase()])
        return { torrents }
      },
      invalidatePlexCache: () => {},
    })
  }

  return { movies, completedTorrent, promote }
}

test('Relay rejects a replacement torrent with the same numeric ID', async ({ onTestFinished }) => {
  const { movies, completedTorrent, promote } = await promotionFixture(onTestFinished)
  const replacement = await completedTorrent(7, replacementHash, ['replacement.mkv'])

  await assert.rejects(promote(originalHash, [0], [replacement]), { statusCode: 404 })
  await assert.rejects(readdir(movies), { code: 'ENOENT' })
})

test('Relay promotes only the selected file of the original torrent after its numeric ID changes', async ({ onTestFinished }) => {
  const { movies, completedTorrent, promote } = await promotionFixture(onTestFinished)
  const original = await completedTorrent(9, originalHash, ['original.mkv', 'unselected.mkv'])
  const replacement = await completedTorrent(7, replacementHash, ['replacement.mkv'])

  const result = await promote(originalHash.toUpperCase(), [0], [replacement, original])
  assert.equal(result.torrentId, 9)
  assert.equal(result.promoted, 1)
  assert.deepEqual(await readdir(movies), ['original.mkv'])
  assert.equal(await readFile(path.join(movies, 'original.mkv'), 'utf8'), 'original.mkv')

  const repeated = await promote(originalHash, [0], [original])
  assert.equal(repeated.results[0].state, 'skipped')
})

test('Relay rejects a stale file selection before linking any of its files', async ({ onTestFinished }) => {
  const { movies, completedTorrent, promote } = await promotionFixture(onTestFinished)
  const original = await completedTorrent(7, originalHash, ['ready.mkv', 'incomplete.mkv'])
  original.files[1].bytesCompleted = 0

  await assert.rejects(promote(originalHash, [0, 1], [original]), { statusCode: 409 })
  await assert.rejects(promote(originalHash, [0, 2], [original]), { statusCode: 409 })
  await assert.rejects(readdir(movies), { code: 'ENOENT' })
})
