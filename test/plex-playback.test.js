import assert from 'node:assert/strict'
import test from 'node:test'
import { findPlexApp, playInPlex, plexRequest, plexWebMovieUrl } from '../server/plex-playback.js'

const c4 = { id: 'c4', address: '192.168.0.213', plexClientId: 'plex-c4' }
const gx = { id: 'gx', address: '192.168.0.201', plexClientId: 'plex-gx' }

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
  const result = await playInPlex({ ratingKey: '901', mediaIndex: 1, offset: 30_000 }, c4, {
    launchPlex: async (tv) => {
      calls.push({ phase: 'launch', tv })
      return { coldStart: false }
    },
    readToken: async () => 'server-token\n',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, options) => {
      calls.push({ pathname, options })
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        return { MediaContainer: { Server: [{ machineIdentifier: c4.plexClientId }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      return null
    },
  })

  assert.deepEqual(waits, [])
  assert.equal(calls[0].pathname, '/identity')
  assert.equal(calls[1].phase, 'launch')
  assert.deepEqual(calls[1].tv, c4)
  assert.equal(calls[2].pathname, '/clients')
  assert.equal(calls[3].pathname, '/playQueues')
  assert.equal(calls[3].options.method, 'POST')
  assert.equal(calls[3].options.token, 'server-token')
  assert.equal(calls[3].options.query.type, 'video')
  assert.equal(calls[3].options.query.uri, 'server://test-server/com.plexapp.plugins.library/library/metadata/901')
  assert.equal(calls[4].pathname, '/player/playback/playMedia')
  assert.equal(calls[4].options.targetClient, c4.plexClientId)
  assert.equal(calls[4].options.query.key, '/library/metadata/901')
  assert.equal(calls[4].options.query.machineIdentifier, 'test-server')
  assert.equal(calls[4].options.query.containerKey, '/playQueues/91')
  assert.equal(calls[4].options.query.mediaIndex, 1)
  assert.equal(calls[4].options.query.offset, 30_000)
  assert.deepEqual(result, { ok: true })
})

test('keeps the ten-second cold-launch delay', async () => {
  const waits = []
  let checks = 0
  await playInPlex({ ratingKey: '902', mediaIndex: 0 }, gx, {
    launchPlex: async () => ({ coldStart: true }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, { targetClient }) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        const clients = [{ machineIdentifier: c4.plexClientId }]
        if (++checks === 2) clients.push({ machineIdentifier: gx.plexClientId })
        return { MediaContainer: { Server: clients } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      assert.equal(targetClient, gx.plexClientId)
      return null
    },
  })

  assert.deepEqual(waits, [10_000, 1_000])
})

test('retries a timed-out client lookup and starts playback when the target appears', async () => {
  const calls = []
  const waits = []
  let checks = 0
  const result = await playInPlex({ ratingKey: '901', mediaIndex: 0 }, c4, {
    launchPlex: async () => ({ coldStart: false }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, options) => {
      calls.push(pathname)
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        if (++checks === 1) throw new DOMException('Client lookup timed out', 'TimeoutError')
        return { MediaContainer: { Server: { machineIdentifier: c4.plexClientId } } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      assert.equal(options.targetClient, c4.plexClientId)
    },
  })

  assert.deepEqual(result, { ok: true })
  assert.deepEqual(waits, [1_000])
  assert.deepEqual(calls, ['/identity', '/clients', '/clients', '/playQueues', '/player/playback/playMedia'])
})

test('keeps repeated client timeouts inside the readiness deadline', async () => {
  let elapsed = 0
  const timeouts = []
  await assert.rejects(playInPlex({ ratingKey: '901', mediaIndex: 0 }, c4, {
    launchPlex: async () => ({ coldStart: false }),
    readToken: async () => 'server-token',
    now: () => elapsed,
    wait: async (milliseconds) => { elapsed += milliseconds },
    requestPlex: async (pathname, { timeoutMs }) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      assert.equal(pathname, '/clients')
      timeouts.push(timeoutMs)
      elapsed += timeoutMs
      throw new DOMException('Client lookup timed out', 'TimeoutError')
    },
  }), { statusCode: 504, message: /did not become ready/ })

  assert.deepEqual(timeouts, [8_000, 6_000])
  assert.equal(elapsed, 15_000)
})

test('fails immediately when the client lookup returns an error other than a timeout', async () => {
  const error = new Error('Plex /clients returned HTTP 401.')
  await assert.rejects(playInPlex({ ratingKey: '901', mediaIndex: 0 }, c4, {
    launchPlex: async () => ({ coldStart: false }),
    readToken: async () => 'server-token',
    wait: () => assert.fail('Unexpected readiness retry'),
    requestPlex: async (pathname) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      assert.equal(pathname, '/clients')
      throw error
    },
  }), error)
})

test('locks starting playback per TV and releases the lock after failure', async () => {
  let failC4
  const c4Launch = new Promise((_, reject) => { failC4 = reject })
  const options = {
    readToken: async () => 'server-token',
    launchPlex: (tv) => tv.id === 'c4' ? c4Launch : Promise.resolve({ coldStart: false }),
    requestPlex: async (pathname, { targetClient }) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') return { MediaContainer: { Server: { machineIdentifier: gx.plexClientId } } }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      assert.equal(targetClient, gx.plexClientId)
    },
  }
  const media = { ratingKey: '902', mediaIndex: 0 }
  const first = playInPlex(media, c4, options)
  const failure = assert.rejects(first, /could not launch/)
  await assert.rejects(playInPlex(media, { ...c4, address: '192.168.0.214' }, options), { statusCode: 409 })
  assert.deepEqual(await playInPlex(media, gx, options), { ok: true })
  failC4(new Error('could not launch'))
  await failure
  await assert.rejects(playInPlex(media, c4, options), /could not launch/)
})

test('sends the resolved TV identifier in the Plex Companion request header', async () => {
  await plexRequest('/player/playback/playMedia', {
    token: 'server-token',
    targetClient: gx.plexClientId,
    fetchImpl: async (_url, { headers }) => {
      assert.equal(headers['X-Plex-Target-Client-Identifier'], gx.plexClientId)
      return new Response('{}')
    },
  })
})

test('builds a local Plex Web movie link without embedding Plex credentials', async () => {
  const url = await plexWebMovieUrl({ ratingKey: '901' }, {
    requestPlex: async (pathname) => {
      assert.equal(pathname, '/identity')
      return { MediaContainer: { machineIdentifier: 'plex-server-test' } }
    },
  })
  assert.equal(url, 'http://192.168.0.25:32400/web/index.html#!/server/plex-server-test/details?key=%2Flibrary%2Fmetadata%2F901')
})
