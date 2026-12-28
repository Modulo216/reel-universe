import assert from 'node:assert/strict'
import { test } from 'vitest'
import { config } from '../server/config.ts'
import { findPlexApp, getPlexPlaybackCounts, playInPlex, plexRequest, plexWebMovieUrl } from '../server/plex-playback.ts'

const livingRoom = { id: 'living-room', address: '192.0.2.213', plexClientId: 'plex-living-room' }
const den = { id: 'den', address: '192.0.2.201', plexClientId: 'plex-den' }

test('counts current Plex playbacks once each and excludes copy-only remuxes from transcodes', async () => {
  const metadata = [
    { Media: [{ Part: [{ decision: 'directplay', Stream: [{ decision: 'directplay' }] }] }] },
    {
      TranscodeSession: { audioDecision: 'copy', videoDecision: 'copy' },
      Media: [{ Part: [{ decision: 'transcode', Stream: [{ decision: 'copy' }] }] }],
    },
    {
      TranscodeSession: { audioDecision: 'transcode', videoDecision: 'copy' },
      Media: [{ Part: [{ Stream: [{ decision: 'transcode' }] }] }],
    },
    { Media: [{ Part: [{ Stream: [{ decision: 'transcode' }] }] }] },
    { Media: [{ Part: [{ Stream: [{ decision: 'transcode', selected: false }] }] }] },
    { TranscodeSession: { audioDecision: 'copy', subtitleDecision: 'burn' } },
  ]
  const counts = await getPlexPlaybackCounts(async (route) => {
    assert.equal(route, '/status/sessions')
    return { MediaContainer: { size: metadata.length, Metadata: metadata } }
  })
  assert.deepEqual(counts, { activeStreams: 6, transcodingStreams: 3 })
})

test('distinguishes idle Plex from missing or incomplete session information', async () => {
  assert.deepEqual(await getPlexPlaybackCounts(async () => ({ MediaContainer: { size: 0 } })), {
    activeStreams: 0, transcodingStreams: 0,
  })
  assert.equal(await getPlexPlaybackCounts(async () => ({ MediaContainer: { size: 1 } })), null)
  assert.equal(await getPlexPlaybackCounts(async () => ({ MediaContainer: { size: 1, Metadata: [null] } })), null)
  assert.equal(await getPlexPlaybackCounts(async () => { throw new Error('Unavailable') }), null)
})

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
  const result = await playInPlex({ ratingKey: '901', mediaIndex: 1, offset: 30_000 }, livingRoom, {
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
        return { MediaContainer: { Server: [{ machineIdentifier: livingRoom.plexClientId }] } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      return null
    },
  })

  assert.deepEqual(waits, [])
  assert.equal(calls[0].pathname, '/identity')
  assert.equal(calls[1].phase, 'launch')
  assert.deepEqual(calls[1].tv, livingRoom)
  assert.equal(calls[2].pathname, '/clients')
  assert.equal(calls[3].pathname, '/playQueues')
  assert.equal(calls[3].options.method, 'POST')
  assert.equal(calls[3].options.token, 'server-token')
  assert.equal(calls[3].options.query.type, 'video')
  assert.equal(calls[3].options.query.uri, 'server://test-server/com.plexapp.plugins.library/library/metadata/901')
  assert.equal(calls[4].pathname, '/player/playback/playMedia')
  assert.equal(calls[4].options.targetClient, livingRoom.plexClientId)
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
  await playInPlex({ ratingKey: '902', mediaIndex: 0 }, den, {
    launchPlex: async () => ({ coldStart: true }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, { targetClient }) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        const clients = [{ machineIdentifier: livingRoom.plexClientId }]
        if (++checks === 2) clients.push({ machineIdentifier: den.plexClientId })
        return { MediaContainer: { Server: clients } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      assert.equal(targetClient, den.plexClientId)
      return null
    },
  })

  assert.deepEqual(waits, [10_000, 1_000])
})

test('retries a timed-out client lookup and starts playback when the target appears', async () => {
  const calls = []
  const waits = []
  let checks = 0
  const result = await playInPlex({ ratingKey: '901', mediaIndex: 0 }, livingRoom, {
    launchPlex: async () => ({ coldStart: false }),
    readToken: async () => 'server-token',
    wait: async (milliseconds) => { waits.push(milliseconds) },
    requestPlex: async (pathname, options) => {
      calls.push(pathname)
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') {
        if (++checks === 1) throw new DOMException('Client lookup timed out', 'TimeoutError')
        return { MediaContainer: { Server: { machineIdentifier: livingRoom.plexClientId } } }
      }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 91 } }
      assert.equal(options.targetClient, livingRoom.plexClientId)
    },
  })

  assert.deepEqual(result, { ok: true })
  assert.deepEqual(waits, [1_000])
  assert.deepEqual(calls, ['/identity', '/clients', '/clients', '/playQueues', '/player/playback/playMedia'])
})

test('keeps repeated client timeouts inside the readiness deadline', async () => {
  let elapsed = 0
  const timeouts = []
  await assert.rejects(playInPlex({ ratingKey: '901', mediaIndex: 0 }, livingRoom, {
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

test('requires a valid Plex queue ID before sending a Companion command', async () => {
  const endpoints = []
  await assert.rejects(playInPlex({ ratingKey: '901', mediaIndex: 0 }, livingRoom, {
    launchPlex: async () => ({ coldStart: false }),
    readToken: async () => 'server-token',
    requestPlex: async (pathname) => {
      endpoints.push(pathname)
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') return { MediaContainer: { Server: [null, { machineIdentifier: livingRoom.plexClientId }] } }
      return { MediaContainer: { playQueueID: { id: 91 } } }
    },
  }), { message: 'Plex did not return a play queue ID.' })
  assert.deepEqual(endpoints, ['/identity', '/clients', '/playQueues'])
})

test('fails immediately when the client lookup returns an error other than a timeout', async () => {
  const error = new Error('Plex /clients returned HTTP 401.')
  await assert.rejects(playInPlex({ ratingKey: '901', mediaIndex: 0 }, livingRoom, {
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
  let failLivingRoom
  const livingRoomLaunch = new Promise((_, reject) => { failLivingRoom = reject })
  const options = {
    readToken: async () => 'server-token',
    launchPlex: (tv) => tv.id === 'living-room' ? livingRoomLaunch : Promise.resolve({ coldStart: false }),
    requestPlex: async (pathname, { targetClient }) => {
      if (pathname === '/identity') return { MediaContainer: { machineIdentifier: 'test-server' } }
      if (pathname === '/clients') return { MediaContainer: { Server: { machineIdentifier: den.plexClientId } } }
      if (pathname === '/playQueues') return { MediaContainer: { playQueueID: 92 } }
      assert.equal(targetClient, den.plexClientId)
    },
  }
  const media = { ratingKey: '902', mediaIndex: 0 }
  const first = playInPlex(media, livingRoom, options)
  const failure = assert.rejects(first, /could not launch/)
  await assert.rejects(playInPlex(media, { ...livingRoom, address: '192.0.2.214' }, options), { statusCode: 409 })
  assert.deepEqual(await playInPlex(media, den, options), { ok: true })
  failLivingRoom(new Error('could not launch'))
  await failure
  await assert.rejects(playInPlex(media, livingRoom, options), /could not launch/)
})

test('sends the resolved TV identifier in the Plex Companion request header', async () => {
  await plexRequest('/player/playback/playMedia', {
    token: 'server-token',
    targetClient: den.plexClientId,
    fetchImpl: async (_url, { headers }) => {
      assert.equal(headers['X-Plex-Target-Client-Identifier'], den.plexClientId)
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
  assert.equal(url, `${config.plexPlaybackUrl.origin}/web/index.html#!/server/plex-server-test/details?key=%2Flibrary%2Fmetadata%2F901`)
})
