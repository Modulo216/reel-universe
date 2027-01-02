import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, statfs } from 'node:fs/promises'
import { createServer } from 'node:http'
import { test, vi } from 'vitest'
import { getCpuTemperatureCelsius } from '../server/cpu-temperature.ts'
import { handleRequest } from '../server/http-server.ts'
import { resolvePlaybackDestination } from '../server/playback-devices.ts'
import { getPlexState } from '../server/plex-library.ts'
import { getPlexPlaybackCounts, plexWebMovieUrl } from '../server/plex-playback.ts'
import { addRadarTorrent } from '../server/radar-transmission.ts'
import { analyzeVideoFile, promoteSelectedFiles, settleCompletedTorrentFiles } from '../server/relay-promotion.ts'
import { findStorageMount } from '../server/storage.ts'
import { getTransmissionState, getTransmissionTransferTotals, transmissionRpc } from '../server/transmission.ts'

vi.mock('node:fs/promises', { spy: true })
vi.mock('../server/config.ts', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, config: { ...original.config, storageUuid: 'fixture-drive', downloadDir: '/fixture/downloads' } }
})
vi.mock('../server/cpu-temperature.ts', { spy: true })
vi.mock('../server/playback-devices.ts', { spy: true })
vi.mock('../server/plex-library.ts', { spy: true })
vi.mock('../server/plex-playback.ts', { spy: true })
vi.mock('../server/radar-transmission.ts', { spy: true })
vi.mock('../server/relay-promotion.ts', { spy: true })
vi.mock('../server/storage.ts', { spy: true })
vi.mock('../server/transmission.ts', { spy: true })

test('validates each mutation before local work, then serves the public response for valid requests', async ({ onTestFinished }) => {
  const hashString = 'a'.repeat(40)
  const downloadHash = 'b'.repeat(40)
  const sourceUrl = 'https://iptorrents.com/download/fixture?passkey=fixture-secret'
  const csrfFeed = 'https://iptorrents.com/t.rss?u=fixture;tp=fixture;29;pins;download'
  const xml = `<rss><channel><title>Fixture</title><item><title>Fixture Movie</title>
    <link>${sourceUrl}</link><guid>https://iptorrents.com/t/7956382</guid>
    <description>4 GB; Movie/HD (S:5 L:1)</description></item></channel></rss>`
  vi.mocked(readFile).mockResolvedValue(csrfFeed)
  const clientFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(xml, {
    headers: { 'Content-Type': 'application/xml' },
  }))
  vi.mocked(findStorageMount).mockResolvedValue({ uuid: 'fixture-drive', source: '/dev/fixture' })
  vi.mocked(getTransmissionState).mockResolvedValue({ online: true, version: '4.1.5' })
  const media = { ratingKey: '91', mediaIndex: 0, offset: 0, title: 'Fixture Movie' }
  const inspected = {
    index: 0, name: 'fixture.mkv', relativePath: 'fixture.mkv', size: 100, bytesCompleted: 100,
    state: 'promoted', message: 'Already promoted', plexState: 'indexed',
    destination: '/fixture/movies/fixture.mkv', _destination: '/fixture/movies/fixture.mkv',
    _source: '/fixture/downloads/fixture.mkv',
  }
  vi.mocked(getPlexState).mockResolvedValue({
    configured: true, online: true, libraryTitle: 'Movies', scanning: false, error: null,
    indexedPaths: new Map([[inspected.destination, media]]),
  })
  vi.mocked(analyzeVideoFile).mockResolvedValue(inspected)
  vi.mocked(settleCompletedTorrentFiles).mockResolvedValue({ files: [inspected] })
  vi.mocked(resolvePlaybackDestination).mockResolvedValue({ tvs: [{ id: 'den', label: 'den' }] })
  const browserUrl = 'http://127.0.0.1:32400/web/index.html#!/fixture'
  vi.mocked(plexWebMovieUrl).mockResolvedValue(browserUrl)
  vi.mocked(transmissionRpc).mockImplementation(async (method, args) => {
    if (method === 'torrent-remove' || method === 'torrent-start') return {}
    assert.equal(method, 'torrent-get')
    if (args.ids?.includes(downloadHash)) {
      return { torrents: [{ hashString: downloadHash, status: 0, percentDone: 0.3, leftUntilDone: 10 }] }
    }
    return { torrents: [{
      id: 7, name: 'Fixture Movie', hashString, status: 6, percentDone: 1, leftUntilDone: 0,
      downloadDir: '/fixture/downloads', files: [{ name: 'fixture.mkv', length: 100, bytesCompleted: 100 }],
    }] }
  })
  vi.mocked(promoteSelectedFiles).mockResolvedValue({ torrentId: 7, promoted: 1, failed: 1, results: [] })
  vi.mocked(addRadarTorrent).mockResolvedValue({ status: 'added', torrent: { id: 8, name: 'Fixture Movie', hashString } })

  const server = createServer(handleRequest)
  server.listen(0, '127.0.0.1')
  onTestFinished(async () => {
    await new Promise((resolve) => server.close(resolve))
    vi.restoreAllMocks()
  })
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const get = async (route) => {
    const response = await clientFetch(base + route, { signal: AbortSignal.timeout(2_000) })
    assert.equal(response.status, 200)
    return response.json()
  }
  const relay = await get('/api/relay/status')
  const feed = await get('/api/feed')
  const itemId = feed.items[0].id
  for (const result of [feed, await get('/api/feed?q=Fixture+Movie')]) {
    assert.equal(result.items[0].iptorrentsUrl, 'https://iptorrents.com/torrent.php?id=7956382')
    assert.ok(!JSON.stringify(result).includes('fixture-secret'))
    assert.ok(!Object.hasOwn(result.items[0], 'sourceUrl'))
  }

  const post = async (route, body, overrides = {}) => {
    const response = await clientFetch(base + route, {
      method: 'POST', body, signal: AbortSignal.timeout(2_000),
      headers: {
        'Content-Type': 'application/json', Origin: base,
        'X-CSRF-Token': route.startsWith('/api/radar/') ? feed.csrfToken : relay.csrfToken,
        ...overrides,
      },
    })
    return { status: response.status, data: await response.json() }
  }
  vi.mocked(findStorageMount).mockClear()
  vi.mocked(getPlexState).mockClear()
  vi.mocked(readFile).mockClear()
  for (const [route, body] of [
    ['/api/relay/remove', { hashString: 7 }],
    ['/api/relay/downloads/action', { hashString: 7, action: 'pause' }],
    ['/api/relay/downloads/action', { hashString: downloadHash, action: 'cancel' }],
    ['/api/relay/promote', { torrentId: 7, fileIndexes: [0] }],
    ['/api/relay/promote', { hashString: 7, fileIndexes: [0] }],
    ['/api/relay/promote', { hashString, fileIndexes: [0, '1'] }],
    ['/api/relay/promote', { hashString, fileIndexes: [] }],
    ['/api/library/play', { id: `${hashString}:0`, tvId: '192.0.2.50' }],
    ['/api/library/play', { id: 'invalid' }],
    ['/api/radar/transmission', { itemId, allowLibraryDuplicate: 'true' }],
    ['/api/radar/transmission', null],
  ]) {
    const rejected = await post(route, JSON.stringify(body))
    assert.equal(rejected.status, 400, route)
    assert.equal(typeof rejected.data.error, 'string')
  }
  assert.equal((await post('/api/relay/remove', '{')).status, 400)
  assert.equal((await post('/api/relay/remove', ' '.repeat(65_537))).status, 413)
  assert.equal((await post('/api/radar/transmission', ' '.repeat(16_385))).status, 413)
  assert.equal((await post('/api/radar/transmission', JSON.stringify({ itemId }), { Origin: 'null' })).status, 403)
  assert.equal((await post('/api/relay/remove', JSON.stringify({ hashString }), { Origin: 'http://example.invalid' })).status, 403)
  assert.equal((await post('/api/relay/remove', JSON.stringify({ hashString }), { 'X-CSRF-Token': 'wrong' })).status, 403)
  assert.equal((await post('/api/relay/downloads/action', JSON.stringify({ hashString: downloadHash, action: 'resume' }), { 'X-CSRF-Token': 'wrong' })).status, 403)
  for (const downstream of [findStorageMount, readFile, getPlexState, resolvePlaybackDestination,
    transmissionRpc, promoteSelectedFiles, addRadarTorrent]) {
    assert.equal(vi.mocked(downstream).mock.calls.length, 0)
  }

  assert.deepEqual(await post('/api/library/play', JSON.stringify({ id: `${hashString}:0` })), {
    status: 200, data: { status: 'choose-destination', browserUrl, tvs: [{ id: 'den', label: 'den' }] },
  })
  assert.equal((await post('/api/relay/promote', JSON.stringify({ hashString, fileIndexes: [0] }))).status, 207)
  assert.deepEqual(vi.mocked(promoteSelectedFiles).mock.lastCall.slice(0, 2), [hashString, [0]])
  assert.equal((await post('/api/radar/transmission', JSON.stringify({ itemId, allowLibraryDuplicate: true }))).data.status, 'added')
  assert.equal((await post('/api/relay/remove', JSON.stringify({ hashString: hashString.toUpperCase() }))).data.deletedLocalData, true)
  assert.deepEqual(vi.mocked(transmissionRpc).mock.calls.at(-1), [
    'torrent-remove', { ids: [hashString], 'delete-local-data': true },
  ])
  assert.deepEqual(await post('/api/relay/downloads/action', JSON.stringify({ hashString: downloadHash, action: 'resume' })), {
    status: 200, data: { action: 'resume' },
  })
  assert.deepEqual(vi.mocked(transmissionRpc).mock.calls.at(-1), ['torrent-start', { ids: [downloadHash] }])
  const completed = await get('/api/relay/torrents')
  assert.equal(completed.torrents[0].files[0].relativePath, 'fixture.mkv')
  assert.ok(!JSON.stringify(completed).includes('/fixture/'))
})

test('loads diagnostics on request and reads capacity only on the expected media mount', async ({ onTestFinished }) => {
  const totals = { uploadedBytes: 125_120_000_000, downloadedBytes: 421_940_000_000 }
  const playback = { activeStreams: 3, transcodingStreams: 1 }
  vi.mocked(readFile).mockResolvedValue('https://iptorrents.com/t.rss?u=fixture;tp=fixture;29;pins;download')
  vi.mocked(findStorageMount).mockResolvedValue({ uuid: 'fixture-drive', source: '/dev/fixture' })
  vi.mocked(statfs).mockResolvedValue({ bsize: 4096, bavail: 1024, bfree: 2048 })
  vi.mocked(getTransmissionState).mockResolvedValue({ online: true, version: '4.1.5' })
  vi.mocked(getPlexState).mockResolvedValue({
    configured: true, online: false, libraryTitle: null, scanning: false, error: 'Unavailable',
  })
  vi.mocked(getTransmissionTransferTotals).mockResolvedValueOnce(totals).mockResolvedValueOnce(null)
  vi.mocked(getPlexPlaybackCounts).mockResolvedValueOnce(playback).mockResolvedValueOnce(null)
  vi.mocked(getCpuTemperatureCelsius).mockResolvedValueOnce(49.125).mockResolvedValueOnce(null)

  const server = createServer(handleRequest).listen(0, '127.0.0.1')
  onTestFinished(async () => {
    await new Promise((resolve) => server.close(resolve))
    vi.restoreAllMocks()
  })
  await once(server, 'listening')
  const get = async (route) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { signal: AbortSignal.timeout(2_000) })
    assert.equal(response.status, 200)
    return response.json()
  }

  const uptimeBefore = Math.floor(process.uptime())
  const app = await get('/api/status')
  assert.ok(Number.isInteger(app.hostUptimeSeconds) && app.hostUptimeSeconds >= 0)
  assert.ok(Number.isInteger(app.backendUptimeSeconds))
  assert.ok(app.backendUptimeSeconds >= uptimeBefore && app.backendUptimeSeconds <= Math.floor(process.uptime()))
  assert.equal(vi.mocked(getTransmissionState).mock.calls.length, 0)
  assert.equal(vi.mocked(getPlexState).mock.calls.length, 0)
  assert.equal(Object.hasOwn(await get('/api/relay/status'), 'diagnostics'), false)
  assert.equal(vi.mocked(getTransmissionTransferTotals).mock.calls.length, 0)
  assert.equal(vi.mocked(getPlexPlaybackCounts).mock.calls.length, 0)
  assert.equal(vi.mocked(statfs).mock.calls.length, 0)
  assert.equal(vi.mocked(getCpuTemperatureCelsius).mock.calls.length, 0)

  const relay = await get('/api/relay/status?include=diagnostics')
  assert.deepEqual(relay.diagnostics, {
    transferTotals: totals, plexPlayback: playback, mediaFreeBytes: 4_194_304, cpuTemperatureCelsius: 49.125,
  })
  assert.equal(relay.storage.mounted, true)

  vi.mocked(findStorageMount).mockResolvedValueOnce({ uuid: 'wrong-drive', source: '/dev/other' })
  assert.deepEqual((await get('/api/relay/status?include=diagnostics')).diagnostics, {
    transferTotals: null, plexPlayback: null, mediaFreeBytes: null, cpuTemperatureCelsius: null,
  })
  assert.equal(vi.mocked(statfs).mock.calls.length, 1)
})
