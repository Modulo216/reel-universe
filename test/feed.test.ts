import assert from 'node:assert/strict'
import { test } from 'vitest'
import { buildFeedUrl, parseRssFeed, SEARCH_CATEGORIES, validateRecommendedFeedUrl } from '../server/feed.ts'

const accountFeed = 'https://iptorrents.com/t.rss?u=example;tp=fixture-passkey'
const recommendedUrl = `${accountFeed};pins;download`

test('validates a Recommended download feed', () => {
  assert.equal(validateRecommendedFeedUrl(`  ${recommendedUrl}\n`), recommendedUrl)
  assert.throws(() => validateRecommendedFeedUrl('https://example.com/feed.xml'), /iptorrents\.com/)
})

test('builds a search URL with fixed categories and an encoded query', () => {
  const result = buildFeedUrl(recommendedUrl, 'The Odyssey & More')
  assert.equal(result, `${accountFeed};${SEARCH_CATEGORIES.join(';')};download;q=The+Odyssey+%26+More`)
})

test('uses the Recommended URL when no query is provided', () => {
  assert.equal(buildFeedUrl(recommendedUrl, '  '), recommendedUrl)
})

test('parses IPTorrents RSS metadata', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>IPT</title><description>IPT - Recommended</description>
    <lastBuildDate>Tue, 22 Dec 2026 15:11:36 +0000</lastBuildDate>
    <item><title>Example Release 1080p</title><link>https://iptorrents.com/download/example</link>
      <guid isPermaLink="true">https://iptorrents.com/t/7956382</guid>
      <pubDate>Tue, 22 Dec 2026 05:01:52 +0000</pubDate>
      <description>1.35 GB; TV/Web-DL (S:2071 L:10)</description>
      <enclosure url="https://iptorrents.com/download/example" type="application/x-bittorrent" />
    </item>
  </channel></rss>`

  const feed = parseRssFeed(xml, { now: new Date('2026-12-22T15:11:36Z') })
  assert.equal(feed.items.length, 1)
  assert.deepEqual(feed.items[0], {
    sourceKey: 'https://iptorrents.com/download/example',
    sourceUrl: 'https://iptorrents.com/download/example',
    iptorrentsUrl: 'https://iptorrents.com/torrent.php?id=7956382',
    title: 'Example Release 1080p',
    size: '1.35 GB',
    category: 'TV/Web-DL',
    seeders: 2071,
    leechers: 10,
    publishedAt: '2026-12-22T05:01:52.000Z',
    publishedLabel: 'Added 10h ago',
  })
})

test('builds details links only from recognized IPTorrents release URLs', () => {
  const xml = `<rss><channel>
    <item><enclosure url="https://iptorrents.com/download.php/123/fixture.torrent?passkey=private"/></item>
    <item><guid>https://iptorrents.com.evil.example/t/456</guid></item>
    <item><guid>https://iptorrents.com/t/456extra</guid></item>
    <item><guid>https://iptorrents.com/t/789/fixture?passkey=private</guid></item>
    <item><guid>http://iptorrents.com/t/987</guid></item>
  </channel></rss>`

  assert.deepEqual(parseRssFeed(xml).items.map((item) => item.iptorrentsUrl), [
    'https://iptorrents.com/torrent.php?id=123',
    undefined,
    undefined,
    'https://iptorrents.com/torrent.php?id=789',
    undefined,
  ])
})

test('includes the year when an older item uses a calendar date', () => {
  const published = new Date(2026, 11, 13, 12)
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>IPT</title><description>IPT search results</description>
    <item><title>Older Release</title><link>https://iptorrents.com/download/older</link>
      <pubDate>${published.toUTCString()}</pubDate>
      <description>21.4 GB; Movie/4K (S:16 L:2)</description>
    </item>
  </channel></rss>`

  const feed = parseRssFeed(xml, { now: new Date(2026, 11, 22, 12) })

  assert.equal(feed.items[0].publishedLabel, 'Dec 13, 2026')
})

test('keeps feed order and handles empty or partially populated items', () => {
  const xml = `<rss><channel><title>Recommended</title>
    <item><title lang="en">First release</title><guid isPermaLink="true">https://iptorrents.com/download/first</guid></item>
    <item><enclosure url="https://iptorrents.com/download/second"/></item>
  </channel></rss>`

  const { items } = parseRssFeed(xml)
  assert.deepEqual(items.map(({ title, sourceUrl, seeders }) => [title, sourceUrl, seeders]), [
    ['First release', 'https://iptorrents.com/download/first', 0],
    ['Untitled release', 'https://iptorrents.com/download/second', 0],
  ])
  assert.deepEqual(parseRssFeed('<rss><channel><title>Empty</title></channel></rss>').items, [])
  assert.throws(() => parseRssFeed('<rss><title>No channel</title></rss>'), /did not return an RSS channel/)
})
