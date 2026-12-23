import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeAvFit, rankAvFitResults, sizeInGigabytes } from '../server/av-fit.js'

function release(id, title, size, seeders = 100) {
  return { id, title, size, seeders }
}

test('normalizes feed sizes to gigabytes', () => {
  assert.equal(sizeInGigabytes('8.5 GB'), 8.5)
  assert.equal(sizeInGigabytes('512 MB'), 0.5)
  assert.equal(sizeInGigabytes('1 TB'), 1024)
  assert.equal(sizeInGigabytes('Size unknown'), null)
})

test('recognizes a strong C4 and Arc Ultra title-based fit', () => {
  const result = analyzeAvFit(release('best', 'Movie 2160p WEB-DL DOVI HDR HEVC DDP5.1 Atmos', '8.4 GB'))
  assert.equal(result.eligible, true)
  assert.deepEqual(result.signals, ['4K', 'HEVC', 'Dolby Vision', 'Dolby Atmos', 'Under 10 GB'])
})

test('does not certify oversized, CAM, or 3D releases', () => {
  assert.equal(analyzeAvFit(release('large', 'Movie 2160p WEB-DL HEVC DDP5.1 Atmos', '14 GB')).eligible, false)
  assert.equal(analyzeAvFit(release('cam', 'Movie 1080p HDCAM x264 AAC', '4 GB')).eligible, false)
  assert.equal(analyzeAvFit(release('3d', 'Movie 1080p 3D BluRay x264 AC3', '7 GB')).eligible, false)
})

test('does not certify TrueHD releases that require native Plex audio transcoding', () => {
  const result = analyzeAvFit(release('truehd', 'Movie 2160p BluRay DOVI HEVC TrueHD 7.1 Atmos', '8 GB'))

  assert.equal(result.eligible, false)
  assert.ok(result.signals.includes('TrueHD Atmos · Transcode'))
})

test('does not mistake HDR10+ for the C4-supported HDR10 format', () => {
  const result = analyzeAvFit(release('hdr10plus', 'Movie 2160p WEB-DL HDR10+ HEVC EAC3', '8 GB'))
  assert.ok(!result.signals.includes('HDR10'))
})

test('promotes only the best three qualifying results and preserves the rest', () => {
  const items = [
    release('plain', 'Movie 1080p WEB-DL x264 AAC', '5 GB', 900),
    release('cam', 'Movie 1080p HDCAM x264 AAC', '2 GB', 5000),
    release('best', 'Movie 2160p WEB-DL DOVI HEVC DDP5.1 Atmos', '8 GB', 200),
    release('third', 'Movie 1080p BluRay x264 AC3', '6 GB', 700),
    release('second', 'Movie 2160p WEB-DL HEVC EAC3', '9 GB', 300),
    release('fourth', 'Movie 720p WEB-DL x264 AAC', '3 GB', 2000),
  ]

  const ranked = rankAvFitResults(items)
  assert.deepEqual(ranked.slice(0, 3).map((item) => item.id), ['best', 'second', 'plain'])
  assert.deepEqual(ranked.slice(0, 3).map((item) => item.avFit.rank), [1, 2, 3])
  assert.deepEqual(ranked.slice(3).map((item) => item.id), ['cam', 'third', 'fourth'])
  assert.ok(ranked.slice(3).every((item) => !item.avFit))
})
