import assert from 'node:assert/strict'
import { test } from 'vitest'
import { config } from '../server/config.js'
import { removeTorrentAndData } from '../server/relay.js'

const mountedStorage = async () => ({ mounted: true })
const hashString = 'a'.repeat(40)
const completedTorrent = {
  id: 42,
  hashString,
  name: 'Example Movie',
  percentDone: 1,
  leftUntilDone: 0,
  downloadDir: config.downloadDir,
}

test('removes a completed torrent and its local data through Transmission', async () => {
  const calls = []
  const rpc = async (method, args) => {
    calls.push({ method, args })
    if (method === 'torrent-get') {
      return { torrents: [completedTorrent] }
    }
    return {}
  }

  const result = await removeTorrentAndData(hashString.toUpperCase(), { rpc, getMount: mountedStorage })
  assert.deepEqual(calls, [
    {
      method: 'torrent-get',
      args: {
        ids: [hashString],
        fields: ['id', 'hashString', 'name', 'percentDone', 'leftUntilDone', 'downloadDir'],
      },
    },
    {
      method: 'torrent-remove',
      args: { ids: [hashString], 'delete-local-data': true },
    },
  ])
  assert.deepEqual(result, {
    torrentId: 42,
    name: 'Example Movie',
    removed: true,
    deletedLocalData: true,
  })
})

test('rejects a stale numeric ID before contacting Transmission', async () => {
  const rpc = async () => assert.fail('Invalid removal request reached Transmission')
  await assert.rejects(removeTorrentAndData(42, { rpc, getMount: mountedStorage }), { statusCode: 400 })
})

test('never removes a different torrent that was assigned the old numeric ID', async () => {
  const rpc = async (method) => {
    assert.equal(method, 'torrent-get')
    return { torrents: [{ ...completedTorrent, hashString: 'b'.repeat(40) }] }
  }
  await assert.rejects(removeTorrentAndData(hashString, { rpc, getMount: mountedStorage }), { statusCode: 404 })
})

test('refuses to remove incomplete torrents', async () => {
  for (const progress of [
    { percentDone: 0.9999999, leftUntilDone: 0 },
    { percentDone: 1, leftUntilDone: 1 },
    { percentDone: 1, leftUntilDone: undefined },
  ]) {
    const rpc = async (method) => {
      assert.equal(method, 'torrent-get')
      return { torrents: [{ ...completedTorrent, ...progress }] }
    }
    await assert.rejects(
      removeTorrentAndData(hashString, { rpc, getMount: mountedStorage }),
      { statusCode: 409, message: /Only completed torrents/ },
    )
  }
})

test('refuses to delete torrent data in a sibling directory with the same prefix', async () => {
  const rpc = async (method) => {
    assert.equal(method, 'torrent-get')
    return { torrents: [{ ...completedTorrent, downloadDir: `${config.downloadDir}-other` }] }
  }

  await assert.rejects(
    removeTorrentAndData(hashString, { rpc, getMount: mountedStorage }),
    /outside the completed-torrents directory/,
  )
})
