import { z } from 'zod'

const text = z.string().nullish()
const numberOrText = z.union([z.number(), z.string()]).nullish()
const numericId = z.union([z.int().positive(), z.string().regex(/^\d+$/)])

// Preserve positions for Plex media versions and multipart offsets.
function plexList<T extends z.ZodType>(item: T) {
  return z.preprocess((value) => [value ?? []].flat(), z.array(item.nullable().catch(null)))
}

const plexClientSchema = z.object({
  machineIdentifier: z.string().min(1),
  name: text,
  address: text,
  host: text,
  product: text,
})

export const plexClientListSchema = plexList(plexClientSchema)
  .transform((clients) => clients.filter((client) => client !== null))

export const plexClientsResponseSchema = z.object({
  MediaContainer: z.object({ Server: plexClientListSchema }),
})

export const plexIdentityResponseSchema = z.object({
  MediaContainer: z.object({ machineIdentifier: z.string().min(1) }),
})

const plexPlaybackDecisionsSchema = z.object({
  audioDecision: text,
  videoDecision: text,
  subtitleDecision: text,
})

const plexPlaybackStreamSchema = z.object({ decision: text, selected: z.boolean().nullish() })
const plexPlaybackPartSchema = z.object({
  selected: z.boolean().nullish(),
  Stream: plexList(plexPlaybackStreamSchema),
})
const plexPlaybackMediaSchema = plexPlaybackDecisionsSchema.extend({
  selected: z.boolean().nullish(),
  Part: plexList(plexPlaybackPartSchema),
})

export const plexPlaybackSessionsSchema = z.object({
  MediaContainer: z.object({
    size: z.union([z.int().nonnegative(), z.string().regex(/^\d+$/).transform(Number)]).optional(),
    Metadata: plexList(z.object({
      TranscodeSession: plexPlaybackDecisionsSchema.nullish(),
      Media: plexList(plexPlaybackMediaSchema),
    })).optional(),
  }),
})

export const plexQueueResponseSchema = z.object({
  MediaContainer: z.object({ playQueueID: numericId }),
})

const plexSectionSchema = z.object({
  key: numericId.nullish(),
  type: text,
  title: text,
  refreshing: z.union([z.boolean(), z.number(), z.string()]).nullish(),
  Location: plexList(z.object({ path: z.string() })),
})

export const plexSectionsResponseSchema = z.object({
  MediaContainer: z.object({ Directory: plexList(plexSectionSchema) }),
})

const plexPartSchema = z.object({ file: text, duration: numberOrText })
const plexMediaSchema = z.object({ Part: plexList(plexPartSchema) })

export const plexMetadataListSchema = plexList(z.object({
  ratingKey: numberOrText,
  title: text,
  year: numberOrText,
  thumb: text,
  Media: plexList(plexMediaSchema),
}))

export const plexIndexPageSchema = z.object({
  MediaContainer: z.object({
    Metadata: z.unknown(),
    size: numberOrText,
    totalSize: numberOrText,
  }),
})

export const plexPosterPathSchema = z.string().regex(/^\/library\/metadata\/\d+\/thumb(?:\/\d+)?$/)

export type PlexClient = z.infer<typeof plexClientSchema>
export type PlexSection = z.infer<typeof plexSectionSchema>
