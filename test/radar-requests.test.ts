import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { createRadarRequests } from '../src/radar-requests.ts'

test('refreshing a fast feed leaves its pending library lookup running', async ({ onTestFinished }) => {
  const libraryResponse = Promise.withResolvers<Response>()
  const requests = createRadarRequests()
  const fetchMock = vi.fn((path: string) => path.startsWith('/api/radar/library-matches?')
    ? libraryResponse.promise
    : Promise.resolve(Response.json({ query: 'Toy Story' })))
  vi.stubGlobal('fetch', fetchMock)
  onTestFinished(() => { vi.unstubAllGlobals() })

  const library = requests.checkLibrary('Toy Story')
  const feed = requests.loadFeed('Toy Story')
  await feed.result
  const refresh = requests.loadFeed('Toy Story')
  await refresh.result

  assert.equal(feed.signal.aborted, true)
  assert.equal(refresh.signal.aborted, false)
  assert.equal(library.signal.aborted, false)
  assert.deepEqual(fetchMock.mock.calls.map(([path]) => path), [
    '/api/radar/library-matches?q=Toy+Story', '/api/feed?q=Toy+Story', '/api/feed?q=Toy+Story',
  ])

  const matches = { matches: ['Toy Story.mkv'], csrfToken: 'fixture' }
  libraryResponse.resolve(Response.json(matches))
  assert.deepEqual(await library.result, matches)
})

test('a newer search and returning to Recommended cancel the previous library lookup', async ({ onTestFinished }) => {
  const requests = createRadarRequests()
  vi.stubGlobal('fetch', (_path: string, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  onTestFinished(() => { vi.unstubAllGlobals() })

  const first = requests.checkLibrary('Toy Story')
  const second = requests.checkLibrary('Toy Story 2')
  assert.equal(first.signal.aborted, true)
  assert.equal(await first.result, null)
  assert.equal(second.signal.aborted, false)

  requests.cancelLibraryCheck()
  assert.equal(second.signal.aborted, true)
  assert.equal(await second.result, null)
})
