import { z } from 'zod'

const rssText = z.union([
  z.string(),
  z.object({ '#text': z.string() }).transform((node) => node['#text']),
]).catch('')

const rssItem = z.object({
  title: rssText,
  description: rssText,
  link: rssText,
  guid: rssText,
  pubDate: rssText,
  enclosure: z.object({ '@_url': z.string() }).optional().catch(undefined),
})

const rssItems = z.preprocess((value) => {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}, z.array(rssItem.catch(rssItem.parse({}))))

export const rssFeedSchema = z.object({
  rss: z.object({
    channel: z.object({
      title: rssText,
      description: rssText,
      lastBuildDate: rssText,
      item: rssItems,
    }),
  }),
})
