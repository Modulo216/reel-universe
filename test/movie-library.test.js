import assert from 'node:assert/strict'
import test from 'node:test'
import { findMovieSearchMatches } from '../server/movie-library.js'

function movieDirectory(files, folders = {}) {
  const listing = { '/movies': files, ...folders }
  return {
    movieDir: '/movies',
    async readDirectory(directory) {
      return listing[directory].map((name) => ({
        name,
        isDirectory: () => Object.hasOwn(listing, `${directory}/${name}`),
        isFile: () => !Object.hasOwn(listing, `${directory}/${name}`),
      }))
    },
  }
}

async function matchedFilenames(query, options) {
  return (await findMovieSearchMatches(query, options)).map(({ filename }) => filename)
}

test('movie searches match sequels and editions by substring and show the original filenames', async () => {
  const movies = movieDirectory([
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

test('movie searches check all matching videos and normalize accents and punctuation', async () => {
  const sequels = Array.from({ length: 7 }, (_, index) => `Raiders_${index + 2}.mp4`)
  const movies = movieDirectory(['Collection', ...sequels, "Amélie's Revenge.mkv"], {
    '/movies/Collection': ['Raiders.mkv', 'Indiana Jones and the Raiders.mkv'],
  })

  assert.deepEqual(await matchedFilenames('Raiders', movies), [
    'Raiders.mkv', ...sequels, 'Indiana Jones and the Raiders.mkv',
  ])
  assert.deepEqual(await matchedFilenames('Amelies Revenge', movies), ["Amélie's Revenge.mkv"])
  assert.deepEqual(await matchedFilenames('Indianajones & the Raiders', movies), ['Indiana Jones and the Raiders.mkv'])
  assert.deepEqual(await findMovieSearchMatches('---', {
    readDirectory: () => assert.fail('Blank search opened the movies directory'),
  }), [])
})
