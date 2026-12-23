import assert from 'node:assert/strict'
import test from 'node:test'
import { findPlexApp, playInPlex } from '../server/plex-playback.js'

test('finds the installed Plex app from the LG application list', () => {
  const plex = findPlexApp([
    { id: 'youtube.leanback.v4', title: 'YouTube' },
    { id: 'cdp-30', title: 'Plex' },
  ])

  assert.deepEqual(plex, { id: 'cdp-30', title: 'Plex' })
})

test('queues the chosen Plex media and starts warm playback without a fixed delay', async () => {
  const calls = []
  const waits = []
  const result = await playInPlex({ ratingKey: '901', mediaIndex: 1, offset: 30_000 }, {
    launchPlex: async () => {
      calls.push({ phase: 'launch' })
      return { coldStart: false }
    },
    readToken: async () => 'server-token\n',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, options) => {
      calls.push({ pathname, options })
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        return { MediaContainer: { Server: [{ machineIdentifier: 'vxpcjwh4xmrqhd6xy9iq9up2' }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      return null
    },
  })

  assert.deepEqual(waits, [])
  assert.equal(calls[0].pathname, '/identity')
  assert.equal(calls[1].phase, 'launch')
  assert.equal(calls[2].pathname, '/clients')
  assert.equal(calls[3].pathname, '/playQueues')
  assert.equal(calls[3].options.method, 'POST')
  assert.equal(calls[3].options.token, 'server-token')
  assert.equal(calls[3].options.query.type, 'video')
  assert.equal(calls[3].options.query.uri, 'server://test-server/com.plexapp.plugins.library/library/metadata/901')
  assert.equal(calls[4].pathname, '/player/playback/playMedia')
  assert.equal(calls[4].options.targetClient, true)
  assert.equal(calls[4].options.query.key, '/library/metadata/901')
  assert.equal(calls[4].options.query.machineIdentifier, 'test-server')
  assert.equal(calls[4].options.query.containerKey, '/playQueues/91')
  assert.equal(calls[4].options.query.mediaIndex, 1)
  assert.equal(calls[4].options.query.offset, 30_000)
  assert.deepEqual(result, { ok: true })
})

test('keeps the ten-second cold-launch delay', async () => {
  const waits = []
  await playInPlex({ ratingKey: '902', mediaIndex: 0 }, {
    launchPlex: async () => ({ coldStart: true }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        return { MediaContainer: { Server: [{ machineIdentifier: 'vxpcjwh4xmrqhd6xy9iq9up2' }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      return null
    },
  })

  assert.deepEqual(waits, [10000])
})
