import assert from 'node:assert/strict'
import test from 'node:test'
import { buildFeedUrl, parseRssFeed, SEARCH_CATEGORIES, validateRecommendedFeedUrl } from '../server/feed.js'

const recommendedUrl = 'https://iptorrents.com/t.rss?u=example;tp=secret;pins;download'

test('validates a Recommended download feed', () => {
  assert.equal(validateRecommendedFeedUrl(`  ${recommendedUrl}\n`), recommendedUrl)
  assert.throws(() => validateRecommendedFeedUrl('https://example.com/feed.xml'), /iptorrents\.com/)
})

test('builds a search URL with fixed categories and an encoded query', () => {
  const result = buildFeedUrl(recommendedUrl, 'The Odyssey & More')
  assert.match(result, new RegExp(`;${SEARCH_CATEGORIES.join(';')};download;q=The\\+Odyssey\\+%26\\+More$`))
  assert.ok(!result.includes(';pins;download'))
})

test('uses the Recommended URL when no query is provided', () => {
  assert.equal(buildFeedUrl(recommendedUrl, '  '), recommendedUrl)
})

test('parses IPTorrents RSS metadata', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>IPT</title><description>IPT - Recommended</description>
    <lastBuildDate>Tue, 22 Dec 2026 15:11:36 +0000</lastBuildDate>
    <item><title>Example Release 1080p</title><link>https://iptorrents.com/download/example</link>
      <guid>https://iptorrents.com/download/example</guid>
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
    title: 'Example Release 1080p',
    size: '1.35 GB',
    category: 'TV/Web-DL',
    seeders: 2071,
    leechers: 10,
    publishedAt: '2026-12-22T05:01:52.000Z',
    publishedLabel: 'Added 10h ago',
  })
})

test('includes the year when an older item uses a calendar date', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>IPT</title><description>IPT search results</description>
    <item><title>Older Release</title><link>https://iptorrents.com/download/older</link>
      <pubDate>Sun, 13 Dec 2026 05:01:52 +0000</pubDate>
      <description>21.4 GB; Movie/4K (S:16 L:2)</description>
    </item>
  </channel></rss>`

  const feed = parseRssFeed(xml, { now: new Date('2026-12-22T15:11:36Z') })

  assert.equal(feed.items[0].publishedLabel, 'Dec 13, 2026')
})
