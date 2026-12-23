import { XMLParser } from 'fast-xml-parser'

export const SEARCH_CATEGORIES = Object.freeze([
  '48', '101', '20', '38', '7', '100', '89', '90', '68', '6', '87', '62', '54', '96', '77',
])

const RECOMMENDED_SUFFIX = ';pins;download'
const descriptionPattern = /^\s*([^;]+?)\s*;\s*(.+?)\s*\(S:(\d+)\s+L:(\d+)\)\s*$/i

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
})

function textValue(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value['#text'] === 'string') return value['#text']
  return ''
}

function asArray(value) {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

function safeDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function publishedLabel(value, now = new Date()) {
  const date = safeDate(value)
  if (!date) return 'Recently added'
  const hours = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 3_600_000))
  if (hours < 1) return 'Added this hour'
  if (hours < 24) return `Added ${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `Added ${days}d ago`
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

export function validateRecommendedFeedUrl(value) {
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

export function buildFeedUrl(recommendedFeedUrl, query = '') {
  const validated = validateRecommendedFeedUrl(recommendedFeedUrl)
  const normalizedQuery = String(query).trim()
  if (!normalizedQuery) return validated

  const suffixIndex = validated.indexOf(RECOMMENDED_SUFFIX)
  const credentialPrefix = validated.slice(0, suffixIndex)
  const encodedQuery = encodeURIComponent(normalizedQuery).replace(/%20/g, '+')
  return `${credentialPrefix};${SEARCH_CATEGORIES.join(';')};download;q=${encodedQuery}`
}

export function parseRssFeed(xml, { now = new Date() } = {}) {
  let document
  try {
    document = xmlParser.parse(xml)
  } catch {
    throw new Error('IPTorrents returned malformed RSS data.')
  }

  const channel = document?.rss?.channel
  if (!channel) throw new Error('IPTorrents did not return an RSS channel.')

  const items = asArray(channel.item).map((item, index) => {
    const description = textValue(item.description)
    const match = description.match(descriptionPattern)
    const sourceUrl = item.enclosure?.['@_url'] || textValue(item.link) || textValue(item.guid)
    const published = textValue(item.pubDate)

    return {
      sourceKey: sourceUrl || `${textValue(item.title)}:${published}:${index}`,
      sourceUrl,
      title: textValue(item.title) || 'Untitled release',
      size: match?.[1]?.trim() || 'Size unknown',
      category: match?.[2]?.trim() || 'Uncategorized',
      seeders: Number.parseInt(match?.[3] || '0', 10),
      leechers: Number.parseInt(match?.[4] || '0', 10),
      publishedAt: safeDate(published)?.toISOString() || '',
      publishedLabel: publishedLabel(published, now),
    }
  })

  return {
    title: textValue(channel.title) || 'IPTorrents',
    description: textValue(channel.description),
    lastBuildDate: safeDate(textValue(channel.lastBuildDate))?.toISOString() || '',
    items,
  }
}
