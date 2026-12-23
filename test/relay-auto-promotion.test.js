import assert from 'node:assert/strict'
import test from 'node:test'
import { autoPromoteVerifiedTorrent } from '../server/relay.js'

test('promotes ready files when all eligible files in a completed torrent are Verified', async () => {
  const promoted = []
  await autoPromoteVerifiedTorrent({ percentDone: 1, files: ['linked.mkv', 'new.mkv', 'notes.txt'] }, {
    inspectFile: async (_torrent, name, index) => name.endsWith('.mkv') ? {
      state: index === 0 ? 'promoted' : 'ready', size: 100, bytesCompleted: 100, _source: name,
    } : null,
    verifyFile: async () => ({ state: 'verified' }),
    promoteFile: async (file) => promoted.push(file._source),
  })
  assert.deepEqual(promoted, ['new.mkv'])
})

test('keeps mixed-verification and incomplete downloads manual', async () => {
  const deps = {
    inspectFile: async (_torrent, name) => ({ state: 'ready', size: 100, bytesCompleted: 100, _source: name }),
    verifyFile: async (name) => ({ state: name === 'verified.mkv' ? 'verified' : 'compatible' }),
    promoteFile: () => assert.fail('Unexpected automatic promotion'),
  }
  assert.deepEqual(await autoPromoteVerifiedTorrent({ percentDone: 1, files: ['verified.mkv', 'compatible.mkv'] }, deps), [])
  assert.deepEqual(await autoPromoteVerifiedTorrent({ percentDone: 0.99, files: ['verified.mkv'] }, deps), [])
})
