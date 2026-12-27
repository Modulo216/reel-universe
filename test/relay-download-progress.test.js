import assert from 'node:assert/strict'
import { test } from 'vitest'
import { getRelayDownloads, getRelayTorrents, mapActiveDownload } from '../server/relay.js'
import { needsFastDownloadRefresh, normalizedDownloadPercent } from '../src/relay-downloads.js'

test('reads fresh download progress while a completed torrent is still being checked', { timeout: 2_000 }, async () => {
  const scanStarted = Promise.withResolvers()
  const finishScan = Promise.withResolvers()
  const completed = { id: 1, percentDone: 1, leftUntilDone: 0 }
  const active = { id: 2, status: 4, percentDone: 0.2, totalSize: 100, leftUntilDone: 80 }

  const library = getRelayTorrents(undefined, {
    rpc: async () => ({ torrents: [completed, active] }),
    settleFiles: async () => {
      scanStarted.resolve()
      await finishScan.promise
      return { files: [] }
    },
    getPlex: async () => ({ online: false }),
  })
  const rpc = async (method, { fields }) => {
    assert.equal(method, 'torrent-get')
    assert.ok(fields.includes('percentDone'))
    assert.ok(fields.includes('peersSendingToUs'))
    assert.ok(!fields.includes('files') && !fields.includes('fileStats'))
    return { torrents: [completed, { ...active }] }
  }
  try {
    await scanStarted.promise
    const first = await getRelayDownloads({ rpc })
    assert.deepEqual(first.map(({ id, percentDone }) => [id, percentDone]), [[2, 0.2]])

    active.percentDone = 0.55
    active.leftUntilDone = 45
    const next = await getRelayDownloads({ rpc })
    assert.deepEqual(next.map(({ id, percentDone }) => [id, percentDone]), [[2, 0.55]])
  } finally {
    finishScan.resolve()
    await library
  }
})

test('maps an incomplete Transmission torrent to safe progress data', () => {
  const download = mapActiveDownload({
    id: 17,
    name: 'Example Download',
    status: 4,
    percentDone: 0.625,
    totalSize: 8_000,
    leftUntilDone: 3_000,
    rateDownload: 2_500,
    eta: 120,
    peersConnected: 8,
    isStalled: false,
    error: 0,
    errorString: '',
    addedDate: 100,
    activityDate: 200,
  })

  assert.deepEqual(download, {
    id: 17,
    name: 'Example Download',
    status: 4,
    percentDone: 0.625,
    totalSize: 8_000,
    downloadedSize: 5_000,
    remainingSize: 3_000,
    rateDownload: 2_500,
    etaSeconds: 120,
    peersConnected: 8,
    isStalled: false,
    errorCode: 0,
    error: '',
    addedDate: 100,
    activityDate: 200,
  })
})

test('normalizes unknown Transmission progress values', () => {
  const download = mapActiveDownload({ percentDone: 2, totalSize: 1_000, leftUntilDone: -1, eta: -2 })

  assert.equal(download.percentDone, 1)
  assert.equal(download.downloadedSize, 1_000)
  assert.equal(download.remainingSize, 0)
  assert.equal(download.etaSeconds, null)
})

test('uses ten-second refresh only for active incomplete statuses', () => {
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 0.5 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 0.999999 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 1, remainingSize: 1 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 3, percentDone: 0.2 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 0, percentDone: 0.5 }]), false)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 1 }]), false)
})

test('normalizes display percentages', () => {
  assert.equal(normalizedDownloadPercent(0.625), 62.5)
  assert.equal(normalizedDownloadPercent(-1), 0)
  assert.equal(normalizedDownloadPercent(2), 100)
})
