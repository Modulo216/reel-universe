import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import type { TestContext } from 'vitest'
import { findMovieLibraryMatches, findMovieSearchMatches } from '../server/movie-library.ts'

async function movieDirectory({ onTestFinished }: TestContext, filenames: string[]) {
  const movieDir = await mkdtemp(path.join(tmpdir(), 'reel-movie-library-'))
  onTestFinished(() => rm(movieDir, { recursive: true, force: true }))
  for (const filename of filenames) {
    const file = path.join(movieDir, filename)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
  }
  return { movieDir }
}

async function matchedFilenames(query: string, options: Parameters<typeof findMovieSearchMatches>[1]) {
  return (await findMovieSearchMatches(query, options)).map(({ filename }) => filename)
}

test('movie searches match sequels and editions by substring and show the original filenames', async (t) => {
  const movies = await movieDirectory(t, [
    'Spiderman 2.mkv',
    'Spiderman 3.mkv',
    'Spider-Man.2.2004.1080p.BluRay.mkv',
    'The Amazing Spider-Man (2012).mkv',
    'Blade.Runner.2049.2017.1080p.BluRay.H264.AAC-LAMA.mp4',
    'Blade runner 2049 108p extended.MKV',
    'Bladerunner.1982.Remastered.mkv',
    'Blade Runner 2049.srt',
    '._Blade.Runner.2049.mkv',
    'Blade.mkv',
  ])

  assert.deepEqual(await matchedFilenames(' sPiDeRmAn ', movies), [
    'Spider-Man.2.2004.1080p.BluRay.mkv', 'Spiderman 2.mkv', 'Spiderman 3.mkv', 'The Amazing Spider-Man (2012).mkv',
  ])
  assert.deepEqual(await matchedFilenames('Blade Runner', movies), [
    'Blade runner 2049 108p extended.MKV',
    'Blade.Runner.2049.2017.1080p.BluRay.H264.AAC-LAMA.mp4',
    'Bladerunner.1982.Remastered.mkv',
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))
  assert.deepEqual(await matchedFilenames('Spiderman 2.mkv', movies), ['Spiderman 2.mkv'])
  assert.deepEqual(await findMovieSearchMatches('Blad Runer', movies), [])
})

test('movie searches check all matching videos and normalize accents and punctuation', async (t) => {
  const sequels = Array.from({ length: 7 }, (_, index) => `Raiders_${index + 2}.mp4`)
  const movies = await movieDirectory(t, [
    ...sequels,
    "Amélie's Revenge.mkv",
    'Collection/Raiders.mkv',
    'Collection/Indiana Jones and the Raiders.mkv',
  ])

  assert.deepEqual(await matchedFilenames('Raiders', movies), [
    'Raiders.mkv', ...sequels, 'Indiana Jones and the Raiders.mkv',
  ])
  const accentedMatches = await matchedFilenames('Amelies Revenge', movies)
  assert.deepEqual(accentedMatches.map((filename) => filename.normalize('NFC')), ["Amélie's Revenge.mkv"])
  assert.deepEqual(await matchedFilenames('Indianajones & the Raiders', movies), ['Indiana Jones and the Raiders.mkv'])
  assert.deepEqual(await findMovieSearchMatches('---', {
    readDirectory: () => assert.fail('Blank search opened the movies directory'),
  }), [])
})

test('the torrent handoff matches the movie and edition while ignoring other years, sequels, and extras', async (t) => {
  const movies = await movieDirectory(t, [
    'Spíder-Man No Way Home (2021)/movie.mp4',
    'Spider-Man No Way Home 2012 1080p.mkv',
    'Spider-Man No Way Home 2.mkv',
    'Spider-Man No Way Home-trailer.mp4',
    'Spider-Man No Way Home Extended Cut.mkv',
  ])
  const matches = await findMovieLibraryMatches('SpiderMan.No.Way.Home.2021.2160p.BluRay', movies)
  assert.deepEqual(matches.map((title) => title.normalize('NFC')), ['Spíder-Man No Way Home (2021)', 'Spider-Man No Way Home Extended Cut'])
})
