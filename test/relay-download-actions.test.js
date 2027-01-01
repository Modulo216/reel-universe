import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'vitest'
import { config } from '../server/config.ts'
import { manageRelayDownload } from '../server/relay-download-actions.ts'

const hashString = 'a'.repeat(40)
const downloading = { hashString, id: 42, status: 4, percentDone: 0.55, leftUntilDone: 450, downloadDir: config.downloadDir }
const paused = { ...downloading, status: 0 }
const completed = { ...paused, status: 6, percentDone: 1, leftUntilDone: 0 }

function fixture(snapshots, session = { 'incomplete-dir-enabled': false }) {
  const mutations = []
  const getMount = async () => ({ mounted: true })
  const rpc = async (method, args) => {
    if (method === 'torrent-get') {
      assert.deepEqual(args.ids, [hashString])
      assert(snapshots.length > 0, 'Unexpected read from Transmission')
      return { torrents: [snapshots.shift()] }
    }
    if (method === 'session-get') return session
    mutations.push([method, args])
    return {}
  }
  return { mutations, options: { rpc, getMount, resolvePath: async (directory) => directory } }
}

test('pauses and resumes only the selected hash and honors an already applied action', async () => {
  const { mutations, options } = fixture([downloading, paused, downloading])
  await manageRelayDownload({ hashString: hashString.toUpperCase(), action: 'pause' }, options)
  await manageRelayDownload({ hashString, action: 'resume' }, options)
  await manageRelayDownload({ hashString, action: 'resume' }, options)
  assert.deepEqual(mutations, [
    ['torrent-stop', { ids: [hashString] }],
    ['torrent-start', { ids: [hashString] }],
  ])
})

test('cancellation waits for the torrent to stop and passes through the choice to delete partial data', async () => {
  for (const deletePartialFiles of [true, false]) {
    const { mutations, options } = fixture([{ ...downloading, percentDone: 1 }, downloading, { ...paused, id: 81 }], {
      'incomplete-dir-enabled': true,
      'incomplete-dir': path.join(config.storageRoot, 'fixture-incomplete'),
    })
    await manageRelayDownload({ hashString, action: 'cancel', deletePartialFiles }, options)
    assert.deepEqual(mutations, [
      ['torrent-stop', { ids: [hashString] }],
      ['torrent-remove', { ids: [hashString], 'delete-local-data': deletePartialFiles }],
    ])
  }
})

test('preserves a torrent that finished before confirmation or while stopping', async () => {
  for (const [snapshots, expected] of [
    [[completed], []],
    [[downloading, completed], [['torrent-stop', { ids: [hashString] }]]],
  ]) {
    const { mutations, options } = fixture(snapshots)
    await assert.rejects(manageRelayDownload({ hashString, action: 'cancel', deletePartialFiles: true }, options), {
      statusCode: 409, message: /no longer an incomplete download/,
    })
    assert.deepEqual(mutations, expected)
  }
})

test('keeps files when the drive or partial files directory cannot be verified', async () => {
  const cancel = { hashString, action: 'cancel', deletePartialFiles: true }
  const missingDrive = fixture([downloading])
  await assert.rejects(manageRelayDownload(cancel, { ...missingDrive.options, getMount: async () => ({ mounted: false }) }), {
    statusCode: 409, message: /storage drive is not mounted/,
  })
  assert.deepEqual(missingDrive.mutations, [])

  const wrongDirectory = fixture([{ ...downloading, downloadDir: `${config.downloadDir}-other` }])
  await assert.rejects(manageRelayDownload(cancel, wrongDirectory.options), { statusCode: 409, message: /outside the configured/ })
  assert.deepEqual(wrongDirectory.mutations, [])

  const wrongPartialDirectory = fixture([downloading], { 'incomplete-dir-enabled': true, 'incomplete-dir': config.movieDir })
  await assert.rejects(manageRelayDownload(cancel, wrongPartialDirectory.options), { statusCode: 409, message: /partial files directory/ })
  assert.deepEqual(wrongPartialDirectory.mutations, [])
})

test('does not mutate a reused numeric ID or run two actions for the same hash concurrently', async () => {
  const stale = fixture([{ ...downloading, hashString: 'b'.repeat(40) }])
  await assert.rejects(manageRelayDownload({ hashString, action: 'pause' }, stale.options), { statusCode: 404 })
  assert.deepEqual(stale.mutations, [])

  const { options, mutations } = fixture([downloading])
  const pause = manageRelayDownload({ hashString, action: 'pause' }, options)
  await assert.rejects(manageRelayDownload({ hashString, action: 'resume' }, options), { statusCode: 409 })
  await pause
  assert.deepEqual(mutations, [['torrent-stop', { ids: [hashString] }]])
})
