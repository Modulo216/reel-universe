import { XMLParser } from 'fast-xml-parser'
import { rssFeedSchema } from './schemas/feed.ts'

export const SEARCH_CATEGORIES = Object.freeze([
  '48', '101', '20', '38', '7', '100', '89', '90', '68', '6', '87', '62', '54', '96', '77',
])

const RECOMMENDED_SUFFIX = ';pins;download'
const IPTORRENTS_ORIGIN = 'https://iptorrents.com'
const descriptionPattern = /^\s*([^;]+?)\s*;\s*(.+?)\s*\(S:(\d+)\s+L:(\d+)\)\s*$/i

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
})

function safeDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function publishedLabel(value: string, now: Date) {
  const date = safeDate(value)
  if (!date) return 'Recently added'
  const hours = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 3_600_000))
  if (hours < 1) return 'Added this hour'
  if (hours < 24) return `Added ${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `Added ${days}d ago`
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

export function validateRecommendedFeedUrl(value: unknown) {
  const trimmed = String(value || '').trim()
  if (!trimmed) throw new Error('The IPTorrents feed URL is not configured.')

  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('The configured IPTorrents feed URL is invalid.')
  }

  if (parsed.protocol !== 'https:' || !['iptorrents.com', 'www.iptorrents.com'].includes(parsed.hostname)) {
    throw new Error('The configured feed must use HTTPS on iptorrents.com.')
  }
  if (parsed.pathname !== '/t.rss' || !trimmed.includes(RECOMMENDED_SUFFIX)) {
    throw new Error('The configured feed is not a Recommended Torrents download feed.')
  }
  if (!trimmed.includes('u=') || !trimmed.includes(';tp=')) {
    throw new Error('The configured feed is missing its account parameters.')
  }

  return trimmed
}

export function buildFeedUrl(recommendedFeedUrl: string, query = '') {
  const validated = validateRecommendedFeedUrl(recommendedFeedUrl)
  const normalizedQuery = String(query).trim()
  if (!normalizedQuery) return validated

  const suffixIndex = validated.indexOf(RECOMMENDED_SUFFIX)
  const credentialPrefix = validated.slice(0, suffixIndex)
  const encodedQuery = encodeURIComponent(normalizedQuery).replace(/%20/g, '+')
  return `${credentialPrefix};${SEARCH_CATEGORIES.join(';')};download;q=${encodedQuery}`
}

function torrentIdFromUrl(value: string, pathPattern: RegExp) {
  const url = URL.parse(value)
  if (!url || (url.origin !== IPTORRENTS_ORIGIN && url.origin !== 'https://www.iptorrents.com')) return
  return pathPattern.exec(url.pathname)?.[1]
}

export function parseRssFeed(xml: string, { now = new Date() } = {}) {
  let document: unknown
  try {
    document = xmlParser.parse(xml)
  } catch {
    throw new Error('IPTorrents returned malformed RSS data.')
  }

  const result = rssFeedSchema.safeParse(document)
  if (!result.success) throw new Error('IPTorrents did not return an RSS channel.')
  const { channel } = result.data.rss

  const items = channel.item.map((item, index) => {
    const match = item.description.match(descriptionPattern)
    const sourceUrl = item.enclosure?.['@_url'] || item.link || item.guid
    const torrentId = torrentIdFromUrl(item.guid, /^\/t\/([1-9]\d*)(?:\/|$)/)
      ?? torrentIdFromUrl(sourceUrl, /^\/download\.php\/([1-9]\d*)(?:\/|$)/)
    const published = item.pubDate

    return {
      sourceKey: sourceUrl || `${item.title}:${published}:${index}`,
      sourceUrl,
      iptorrentsUrl: torrentId ? `${IPTORRENTS_ORIGIN}/torrent.php?id=${torrentId}` : undefined,
      title: item.title || 'Untitled release',
      size: match?.[1]?.trim() || 'Size unknown',
      category: match?.[2]?.trim() || 'Uncategorized',
      seeders: Number.parseInt(match?.[3] || '0', 10),
      leechers: Number.parseInt(match?.[4] || '0', 10),
      publishedAt: safeDate(published)?.toISOString() || '',
      publishedLabel: publishedLabel(published, now),
    }
  })

  return {
    title: channel.title || 'IPTorrents',
    description: channel.description,
    lastBuildDate: safeDate(channel.lastBuildDate)?.toISOString() || '',
    items,
  }
}
