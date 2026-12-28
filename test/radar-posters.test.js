import assert from 'node:assert/strict'
import { test } from 'vitest'
import { createRadarPosterLookup, radarPosterIdentity } from '../server/radar-posters.ts'

const movie = (title) => radarPosterIdentity({ title, category: 'Movie/HD/Bluray' })
const posterResponse = () => new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), { headers: { 'Content-Type': 'image/jpeg' } })

test('shares poster identities across encodes while keeping sequels and movie years distinct', () => {
  const second = movie('Toy Story 2 1999 1080p BluRay x264')
  assert.equal(second.title, 'toy story 2')
  assert.equal(second.year, '1999')
  assert.equal(second.key, movie('Toy.Story.2.1999.2160p.UHD.BluRay.HEVC').key)
  const keys = ['Toy Story 1995', 'Toy Story 2 1999', 'Toy Story 3 2010', 'Toy Story 4 2019', 'Toy Story 5 2026']
    .map((title) => movie(`${title} 1080p`).key)
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(movie('Blade Runner 2049 2017 2160p UHD').title, 'blade runner 2049')
  assert.notEqual(movie('Ghostbusters 1984 1080p').key, movie('Ghostbusters 2016 1080p').key)
})

test('skips missing years and movie packs and handles a dated episode as a series', () => {
  assert.equal(movie('Toy Story 1080p BluRay'), null)
  assert.equal(movie('Toy Story 1995-2026 2160p Collection'), null)
  assert.equal(radarPosterIdentity({ title: 'Toy Story 1995 1080p', category: 'Movie/Packs' }), null)
  assert.equal(radarPosterIdentity({ title: 'Toy Story 1995 1080p', category: 'Games' }), null)
  const show = radarPosterIdentity({ title: 'Example Show 2023 S02E03 1080p WEB-DL', category: 'TV/Web-DL' })
  assert.deepEqual({ kind: show.kind, title: show.title, year: show.year }, { kind: 'tv', title: 'example show', year: '2023' })
})

test('selects the exact movie and shares one poster fetch across encodes', async () => {
  const requests = []
  const lookup = createRadarPosterLookup({
    readToken: async () => 'fixture-token',
    fetchImpl: async (url, { headers }) => {
      requests.push({ url, headers })
      if (url.hostname === 'image.tmdb.org') return posterResponse()
      return Response.json({ results: [
        { id: 5, title: 'Toy Story 5', release_date: '2026-06-19', poster_path: '/sequel.jpg' },
        { id: 9, title: 'Toy Story', release_date: '2010-06-18', poster_path: '/wrong-year.jpg' },
        { id: 1, title: 'Toy Story', release_date: '1995-11-22', poster_path: '/first.jpg' },
      ] })
    },
  })
  const [first, second] = await Promise.all([
    lookup(movie('Toy Story 1995 1080p BluRay')),
    lookup(movie('Toy Story 1995 2160p HEVC')),
  ])
  assert.equal(first?.contentType, 'image/jpeg')
  assert.deepEqual(second, first)
  assert.deepEqual(await lookup(movie('Toy Story 1995 720p')), first)
  assert.deepEqual(requests.map(({ url }) => url.pathname), ['/3/search/movie', '/t/p/w342/first.jpg'])
  assert.equal(requests[0].url.searchParams.get('query'), 'toy story')
  assert.equal(requests[0].url.searchParams.get('primary_release_year'), '1995')
  assert.equal(requests[0].headers.Authorization, 'Bearer fixture-token')
  assert.equal(requests[1].headers, undefined)
})

test('looks up the series by its first-air year when an episode is requested', async () => {
  const requests = []
  const lookup = createRadarPosterLookup({
    readToken: async () => 'fixture-token',
    fetchImpl: async (url) => {
      requests.push(url)
      if (url.hostname === 'image.tmdb.org') return posterResponse()
      return Response.json({ results: [
        { id: 1, name: 'Example Show', first_air_date: '2011-02-15', poster_path: '/older-show.jpg' },
        { id: 2, name: 'Example Show', first_air_date: '2023-01-10', poster_path: '/show.jpg' },
      ] })
    },
  })
  const show = radarPosterIdentity({ title: 'Example Show 2023 S01E01 1080p', category: 'TV/Web-DL' })
  assert.equal((await lookup(show))?.contentType, 'image/jpeg')
  assert.deepEqual(requests.map((url) => url.pathname), ['/3/search/tv', '/t/p/w342/show.jpg'])
  assert.equal(requests[0].searchParams.get('first_air_date_year'), '2023')
})

test('retries an invalid search response and skips malformed rows beside a valid match', async () => {
  const requests = []
  const lookup = createRadarPosterLookup({
    readToken: async () => 'fixture-token',
    fetchImpl: async (url) => {
      requests.push(url.pathname)
      if (url.hostname === 'image.tmdb.org') return posterResponse()
      if (requests.length === 1) return Response.json({ results: null })
      return Response.json({ page: 1, results: [
        null,
        { id: 2, name: 'Toy Story', release_date: { year: 1995 }, poster_path: '/invalid.jpg' },
        { id: 1, title: 'Toy Story', release_date: '1995-11-22', poster_path: '/first.jpg', overview: 'Extra field' },
      ] })
    },
  })
  const identity = movie('Toy Story 1995 1080p BluRay')
  assert.equal(await lookup(identity), null)
  assert.equal((await lookup(identity))?.contentType, 'image/jpeg')
  assert.deepEqual(requests, ['/3/search/movie', '/3/search/movie', '/t/p/w342/first.jpg'])
})

test('prefers a dominant title-and-year match and still skips close matches', async () => {
  for (const [title, year, featureVotes, alternateVotes, alternatePoster, expected] of [
    ['Rocky', '1976', 9_000, 0, '/short.jpg', true],
    ['Predator', '1987', 9_000, 0, null, true],
    ['Example Film', '1980', 900, 800, '/other.jpg', false],
  ]) {
    let imageRequests = 0
    const lookup = createRadarPosterLookup({
      readToken: async () => 'fixture-token',
      fetchImpl: async (url) => {
        if (url.hostname === 'image.tmdb.org') {
          imageRequests += 1
          assert.equal(url.pathname, '/t/p/w342/feature.jpg')
          return posterResponse()
        }
        return Response.json({ results: [
          { id: 99, title, release_date: `${year}-10-05`, vote_count: alternateVotes, poster_path: alternatePoster },
          { id: 10, title, release_date: `${year}-12-03`, vote_count: featureVotes, poster_path: '/feature.jpg' },
        ] })
      },
    })
    assert.equal(Boolean(await lookup(movie(`${title} ${year} 1080p BluRay`))), expected)
    assert.equal(imageRequests, Number(expected))
  }
})

test('backs off on rate limits and allows a later attempt', async () => {
  let clock = 0
  let calls = 0
  const lookup = createRadarPosterLookup({
    now: () => clock,
    readToken: async () => 'fixture-token',
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) return new Response('', { status: 429, headers: { 'Retry-After': '2' } })
      if (calls === 2) return Response.json({ results: [{ id: 1, title: 'Toy Story', release_date: '1995-11-22', poster_path: '/first.jpg' }] })
      return posterResponse()
    },
  })
  const identity = movie('Toy Story 1995 1080p')
  assert.equal(await lookup(identity), null)
  assert.equal(await lookup(identity), null)
  assert.equal(calls, 1)
  clock = 2_001
  assert.equal((await lookup(identity)).contentType, 'image/jpeg')
})
