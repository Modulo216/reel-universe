import assert from 'node:assert/strict'
import { test } from 'vitest'
import { analyzeAvFit, rankAvFitResults, sizeInGigabytes } from '../server/av-fit.ts'

function release(id: string, title: string, size: string, seeders = 100) {
  return { id, title, size, seeders }
}

test('normalizes feed sizes to gigabytes', () => {
  assert.equal(sizeInGigabytes('8.5 GB'), 8.5)
  assert.equal(sizeInGigabytes('512 MB'), 0.5)
  assert.equal(sizeInGigabytes('1 TB'), 1024)
  assert.equal(sizeInGigabytes('Size unknown'), null)
})

test('recognizes a strong title-based A/V fit', () => {
  const result = analyzeAvFit(release('best', 'Movie 2160p WEB-DL DOVI HDR HEVC DDP5.1 Atmos', '8.4 GB'))
  assert.equal(result.eligible, true)
  assert.deepEqual(result.signals, ['4K', 'HEVC', 'Dolby Vision', 'Dolby Atmos', 'Under 10 GB'])
})

test('does not certify CAM or 3D releases even when the A/V tags otherwise qualify', () => {
  const source = 'Movie 1080p HEVC EAC3'
  assert.equal(analyzeAvFit(release('standard', source, '7 GB')).eligible, true)
  assert.equal(analyzeAvFit(release('cam', `${source} HDCAM`, '7 GB')).eligible, false)
  assert.equal(analyzeAvFit(release('3d', `${source} 3D BluRay`, '7 GB')).eligible, false)
})

test('does not certify TrueHD releases that require native Plex audio transcoding', () => {
  const result = analyzeAvFit(release('truehd', 'Movie 2160p BluRay DOVI HEVC TrueHD 7.1 Atmos', '8 GB'))

  assert.equal(result.eligible, false)
  assert.ok(result.signals.includes('TrueHD Atmos · Transcode'))
})

test('keeps DTS-HD releases in search results without awarding Reel Certified', () => {
  const title = 'Movie 2020 2160p BluRay DV HEVC DDP5.1'
  const playable = release('playable', title, '7 GB')

  for (const tag of ['DTS-HD MA', 'DTS HD HRA', 'DTS.HD', 'DTSHD', 'DTSHDMA', 'DTSHDMA7.1', '_DTS_HD_MA_']) {
    const dtsHd = release('dts-hd', `${title} ${tag}`, '8 GB')
    const ranked = rankAvFitResults([dtsHd, playable], 'Movie 2020')

    assert.equal(analyzeAvFit(dtsHd).eligible, false, tag)
    assert.deepEqual(ranked.map(({ id, avFit }) => [id, avFit?.rank]), [
      ['playable', 1],
      ['dts-hd', undefined],
    ], tag)
  }

  assert.equal(analyzeAvFit(release('dts', `${title} DTS`, '7 GB')).eligible, true)
})

test('distinguishes HDR10+ from HDR10', () => {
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
  assert.deepEqual(ranked.slice(0, 3).map((item) => item.id), ['best', 'second', 'third'])
  assert.deepEqual(ranked.slice(0, 3).map((item) => item.avFit?.rank), [1, 2, 3])
  assert.deepEqual(ranked.slice(3).map((item) => item.id), ['plain', 'fourth', 'cam'])
  assert.ok(ranked.slice(3).every((item) => !item.avFit))
})

test('prefers stronger A/V fit before applying the size bonus', () => {
  const items = [
    release('larger', 'Movie 1080p WEB-DL x264 AAC', '7 GB', 900),
    release('stronger', 'Movie 1080p WEB-DL HEVC EAC3', '1.5 GB', 5),
  ]

  assert.deepEqual(rankAvFitResults(items).map(({ id }) => id), ['stronger', 'larger'])
})

test('ranks common Blu-ray source tags ahead of otherwise equivalent WEB-DL releases', () => {
  const title = 'Movie 1080p HEVC EAC3'
  const web = release('web', `${title} WEB-DL`, '5 GB')
  for (const tag of ['BluRay', 'Blu-Ray', 'Blu Ray', 'Blu.Ray', 'BluRayRip', 'BluRay REMUX', 'BDRip']) {
    const bluRay = release('blu-ray', `${title} ${tag}`, '5 GB')
    assert.deepEqual(rankAvFitResults([web, bluRay]).map(({ id }) => id), ['blu-ray', 'web'], tag)
  }
})

test('ranks the Hangover BluRayRip with Dolby Digital Plus above the Dolby Digital WEB-DL', () => {
  const items = [
    release('web', 'The Hangover 2009 NORDiC 1080p WEB-DL H 265 DD5 1-CiNEMiX', '1.91 GB', 6),
    release('blu-ray', 'The Hangover 2009 1080p BluRayRip EAC3 5 1 x265-Lootera', '2.26 GB', 17),
  ]

  assert.deepEqual(rankAvFitResults(items, 'The Hangover').map(({ id }) => id), ['blu-ray', 'web'])
})

test('lists Reel Certified picks before oversized releases for the same title and year', () => {
  const title = 'The Hangover 2009 1080p WEB-DL HEVC EAC3'
  const items = [
    release('oversized', 'The Hangover 2009 2160p WEB-DL Dolby Vision HEVC DDP5.1 Atmos', '17.4 GB', 1000),
    release('small', title, '1.91 GB'),
    release('large', title, '8 GB'),
    release('medium', title, '3.56 GB'),
  ]

  const ranked = rankAvFitResults(items, 'The Hangover')
  assert.deepEqual(ranked.map(({ id }) => id), ['large', 'medium', 'small', 'oversized'])
  assert.deepEqual(ranked.map(({ avFit }) => avFit?.rank), [1, 2, 3, undefined])
})

test('keeps Rocky picks together and prefers numbered sequels over incidental title matches', () => {
  const items = [
    release('original-large', 'Rocky 1976 2160p BluRay DV HEVC EAC3', '18 GB'),
    release('original-fit', 'Rocky 1976 1080p BluRay HEVC', '7 GB'),
    release('horror', 'The Rocky Horror Picture Show 1975 2160p BluRay DV HEVC EAC3', '8 GB'),
    release('sequel-two', 'Rocky II 1979 1080p BluRay H264 AC3', '7 GB'),
    release('sequel-three', 'Rocky III 1982 1080p BluRay HEVC EAC3', '6 GB'),
  ]
  const broad = rankAvFitResults(items, 'Rocky')
  assert.deepEqual(broad.map(({ id }) => id), ['original-fit', 'sequel-three', 'sequel-two', 'original-large', 'horror'])
  assert.deepEqual(broad.map(({ avFit }) => avFit?.rank), [1, 2, 3, undefined, undefined])
  assert.deepEqual(rankAvFitResults(items, 'Rocky 1976').slice(0, 2).map(({ id }) => id), ['original-fit', 'original-large'])
})

test('treats Predator as a closer title match than The Predator', () => {
  const items = [
    release('the-predator', 'The Predator 2018 2160p DV BluRay HEVC EAC3', '7 GB'),
    release('predator', 'Predator 1987 1080p WEB-DL H264 EAC3', '5 GB'),
  ]
  assert.equal(rankAvFitResults(items, 'Predator')[0].id, 'predator')
  assert.equal(rankAvFitResults(items, 'The Predator')[0].id, 'the-predator')
})

test('ramps the size bonus to 7 GB, then uses seeds and date to break ties through 10 GB', () => {
  const title = 'Movie 1080p WEB-DL HEVC EAC3'
  const items = [
    release('small', title, '1.5 GB', 900),
    { ...release('target', title, '7 GB', 40), publishedAt: '2026-12-02T12:00:00Z' },
    release('medium', title, '5 GB', 600),
    { ...release('middle', title, '8 GB', 50), publishedAt: '2026-12-01T12:00:00Z' },
    { ...release('limit', title, '10 GB', 40), publishedAt: '2026-12-03T12:00:00Z' },
    release('almost', title, '6.9 GB', 100),
    release('over', title, '10.1 GB', 1000),
  ]

  const ranked = rankAvFitResults(items)
  assert.deepEqual(ranked.map(({ id }) => id), ['middle', 'limit', 'target', 'almost', 'medium', 'small', 'over'])
  assert.deepEqual(ranked.slice(0, 3).map(({ avFit }) => avFit?.rank), [1, 2, 3])
  assert.equal(analyzeAvFit(items[items.length - 1]).eligible, false)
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
  assert.equal(relatedOnly[0].avFit?.rank, 1)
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
