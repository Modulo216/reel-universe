import assert from 'node:assert/strict'
import test from 'node:test'
import { findPlexApp, playAkiraPoc } from '../server/plex-play-poc.js'

test('finds the installed Plex app from the LG application list', () => {
  const plex = findPlexApp([
    { id: 'youtube.leanback.v4', title: 'YouTube' },
    { id: 'cdp-30', title: 'Plex' },
  ])

  assert.deepEqual(plex, { id: 'cdp-30', title: 'Plex' })
})

test('runs the fixed Akira queue and playback workflow after launching Plex', async () => {
  const calls = []
  const waits = []
  const result = await playAkiraPoc({
    launchPlex: async () => {
      calls.push({ phase: 'launch' })
      return { plexAppId: 'cdp-30', coldStart: false }
    },
    readToken: async () => 'server-token\n',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, options) => {
      calls.push({ pathname, options })
      if (pathname === '/clients') {
        return { MediaContainer: { Server: [{ machineIdentifier: 'vxpcjwh4xmrqhd6xy9iq9up2' }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      return null
    },
  })

  assert.deepEqual(waits, [])
  assert.equal(calls[0].phase, 'launch')
  assert.equal(calls[1].pathname, '/clients')
  assert.equal(calls[1].options.targetClient, false)
  assert.equal(calls[2].pathname, '/playQueues')
  assert.equal(calls[2].options.method, 'POST')
  assert.equal(calls[2].options.token, 'server-token')
  assert.equal(calls[2].options.query.type, 'video')
  assert.match(calls[2].options.query.uri, /metadata\/507$/)
  assert.equal(calls[3].pathname, '/player/playback/playMedia')
  assert.equal(calls[3].options.query.key, '/library/metadata/507')
  assert.equal(calls[3].options.query.machineIdentifier, '8e5bc7bfba44457f8982305729cf8279fb6b5bd9')
  assert.equal(calls[3].options.query.containerKey, '/playQueues/91')
  assert.equal(result.ok, true)
  assert.equal(result.title, 'Akira')
  assert.equal(result.plexAppId, 'cdp-30')
})

test('waits ten seconds before playback during the cold-launch timing experiment', async () => {
  const waits = []
  await playAkiraPoc({
    launchPlex: async () => ({ plexAppId: 'cdp-30', coldStart: true }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname) => {
      if (pathname === '/clients') {
        return { MediaContainer: { Server: [{ machineIdentifier: 'vxpcjwh4xmrqhd6xy9iq9up2' }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      return null
    },
  })

  assert.deepEqual(waits, [10000])
})
