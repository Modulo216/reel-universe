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

test('sorts all releases by AV fit and badges the first three qualifying releases', () => {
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
  assert.deepEqual(ranked.slice(3).map((item) => item.id), ['third', 'fourth', 'cam'])
  assert.ok(ranked.slice(3).every((item) => !item.avFit))
})

test('puts all title-and-year matches before higher-scoring releases from other years', () => {
  const strong = '2160p WEB-DL HEVC DDP5.1 Atmos'
  const items = [
    release('other-year', `Ghostbusters 2021 ${strong}`, '6 GB'),
    release('sequel', `Ghostbusters Afterlife 2021 ${strong}`, '6 GB'),
    release('third', 'Ghostbusters.1984.Remastered.720p.BluRay.x264.AC3', '5 GB'),
    release('bundle', `Ghostbusters 1984-2021 ${strong}`, '6 GB'),
    release('first', 'Ghostbusters (1984) REPACK2 BluRay 1080p DDP5.1 Atmos x265', '7 GB'),
    release('fourth', 'Ghostbusters 1984 1080p HDCAM x264 AAC', '4 GB'),
    release('second', '[English Turkish] Ghostbusters 1984 REMASTERED iNTERNAL 1080p BluRay x264 AC3', '6 GB'),
  ]
  for (const query of ['Ghostbusters 1984', 'Ghostbusters (1984)', 'Ghostbusters.1984']) {
    const ranked = rankAvFitResults(items, query)
    assert.deepEqual(ranked.slice(0, 4).map(({ id }) => id), ['first', 'second', 'third', 'fourth'])
    assert.deepEqual(ranked.filter(({ avFit }) => avFit).map(({ id }) => id), ['first', 'second', 'third'])
    assert.equal(ranked.length, items.length)
  }
  assert.equal(rankAvFitResults(items, 'Ghostbusters Afterlife')[0].id, 'sequel')
})

test('distinguishes numbered Toy Story films and awards remaining badges to related results', () => {
  const items = [
    release('five', 'Toy Story 5 2026 2160p WEB-DL HEVC DDP5.1 Atmos', '6 GB'),
    release('one', 'Toy Story 1995 1080p BluRay x264 AC3', '6 GB'),
    release('two', 'Toy Story 2 1999 720p BluRay x264 AAC', '4 GB'),
  ]
  assert.equal(rankAvFitResults(items, 'Toy Story')[0].id, 'one')
  assert.equal(rankAvFitResults(items, 'Toy Story 1995')[0].id, 'one')
  const ranked = rankAvFitResults(items, 'Toy Story 2 1999')
  assert.equal(ranked[0].id, 'two')
  assert.deepEqual(ranked.map(({ avFit }) => avFit?.rank), [1, 2, 3])
  const relatedOnly = rankAvFitResults([items[0], items[2]], 'Toy Story')
  assert.equal(relatedOnly[0].id, 'five')
  assert.equal(relatedOnly[0].avFit.rank, 1)
})

test('treats Rambo III and Rambo 3 as one title and recognizes First Blood subtitles', () => {
  const items = [
    release('part-two', 'Rambo First Blood Part II 1985 2160p WEB-DL HEVC DDP5.1 Atmos', '7 GB'),
    release('last', 'Rambo Last Blood 2019 2160p WEB-DL HEVC DDP5.1 Atmos', '6 GB'),
    release('three-roman', 'Rambo III 1988 1080p BluRay x264 AAC', '6 GB'),
    release('three-arabic', '[Turkish English] Rambo 3 1988 720p BluRay x264 AAC', '4 GB'),
    release('first', 'First Blood 1982 1080p BluRay x264 AAC', '6 GB'),
    release('standalone', 'Rambo 2008 1080p BluRay x264 AAC', '6 GB'),
  ]
  for (const query of ['Rambo 3', 'Rambo III', 'Rambo 3 1988']) {
    assert.deepEqual(rankAvFitResults(items, query).slice(0, 2).map(({ id }) => id), ['three-roman', 'three-arabic'])
  }
  assert.equal(rankAvFitResults(items, 'Rambo')[0].id, 'standalone')
  assert.equal(rankAvFitResults(items, 'First Blood')[0].id, 'first')
  assert.equal(rankAvFitResults(items, 'Rambo First Blood Part 2')[0].id, 'part-two')
})

test('recognizes year-like title numbers separately from release years', () => {
  const items = [
    release('blade-original', 'Blade Runner 1982 2160p UHD BluRay HEVC EAC3 Atmos', '8 GB'),
    release('blade-sequel', 'Blade Runner 2049 2017 1080p BluRay x264 AAC', '6 GB'),
    release('wonder-original', 'Wonder Woman 2017 2160p WEB-DL HEVC DDP5.1 Atmos', '7 GB'),
    release('wonder-sequel', 'Wonder Woman 1984 2020 1080p BluRay x264 AAC', '6 GB'),
  ]
  for (const query of ['Blade Runner 2049', 'Blade Runner 2049 2017', 'Blade Runner 2049 (2017)']) {
    assert.equal(rankAvFitResults(items, query)[0].id, 'blade-sequel')
  }
  assert.equal(rankAvFitResults(items, 'Blade Runner 1982')[0].id, 'blade-original')
  assert.equal(rankAvFitResults(items, 'Wonder Woman 1984')[0].id, 'wonder-sequel')
  assert.equal(rankAvFitResults(items, 'Wonder Woman 1984 2020')[0].id, 'wonder-sequel')
})
