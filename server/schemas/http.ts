import { z } from 'zod'
import { playbackDeviceIdSchema } from './playback-devices.ts'

export const torrentHashSchema = z.string().regex(/^[a-f0-9]{40}$/i)

export const relayRemoveSchema = z.object({ hashString: torrentHashSchema })

export const relayDownloadActionSchema = z.discriminatedUnion('action', [
  z.object({ hashString: torrentHashSchema, action: z.literal('pause') }),
  z.object({ hashString: torrentHashSchema, action: z.literal('resume') }),
  z.object({ hashString: torrentHashSchema, action: z.literal('cancel'), deletePartialFiles: z.boolean() }),
])

export const relayPromoteSchema = z.object({
  hashString: torrentHashSchema,
  fileIndexes: z.array(z.int().nonnegative()).min(1),
})

const libraryItemIdSchema = z.union([
  z.string().regex(/^[a-f0-9]{40}:\d{1,8}$/i).transform((id) => {
    const [hash, index] = id.split(':')
    return { kind: 'download' as const, hash, fileIndex: Number(index) }
  }),
  z.string().regex(/^movie:[a-f0-9]{24}$/).transform((id) => ({ kind: 'movie' as const, id })),
])

export const libraryPlaySchema = z.object({
  id: libraryItemIdSchema,
  tvId: playbackDeviceIdSchema.optional(),
})

export const radarHandoffSchema = z.object({
  itemId: z.string().regex(/^[a-f0-9]{20}$/),
  allowLibraryDuplicate: z.boolean().optional(),
})
