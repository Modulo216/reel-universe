import assert from 'node:assert/strict'
import test from 'node:test'
import { removeTorrentAndData } from '../server/relay.js'

const mountedStorage = async () => ({ mounted: true })

test('removes a completed torrent and its local data through Transmission', async () => {
  const calls = []
  const rpc = async (method, args) => {
    calls.push({ method, args })
    if (method === 'torrent-get') {
      return {
        torrents: [{
          id: 42,
          name: 'Example Movie',
          percentDone: 1,
          downloadDir: '/storage/torrents/complete',
        }],
      }
    }
    return {}
  }

  const result = await removeTorrentAndData(42, { rpc, getMount: mountedStorage })
  assert.deepEqual(calls, [
    {
      method: 'torrent-get',
      args: { ids: [42], fields: ['id', 'name', 'percentDone', 'downloadDir'] },
    },
    {
      method: 'torrent-remove',
      args: { ids: [42], 'delete-local-data': true },
    },
  ])
  assert.deepEqual(result, {
    torrentId: 42,
    name: 'Example Movie',
    removed: true,
    deletedLocalData: true,
  })
})

test('refuses to remove incomplete torrents', async () => {
  let removeCalled = false
  const rpc = async (method) => {
    if (method === 'torrent-remove') removeCalled = true
    return { torrents: [{ id: 7, percentDone: 0.8, downloadDir: '/storage/torrents/complete' }] }
  }

  await assert.rejects(
    removeTorrentAndData(7, { rpc, getMount: mountedStorage }),
    /Only completed torrents/,
  )
  assert.equal(removeCalled, false)
})

test('refuses to delete torrent data outside the completed directory', async () => {
  let removeCalled = false
  const rpc = async (method) => {
    if (method === 'torrent-remove') removeCalled = true
    return { torrents: [{ id: 9, percentDone: 1, downloadDir: '/storage/other' }] }
  }

  await assert.rejects(
    removeTorrentAndData(9, { rpc, getMount: mountedStorage }),
    /outside the completed-torrents directory/,
  )
  assert.equal(removeCalled, false)
})
