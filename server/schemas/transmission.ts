import { z } from 'zod'

export const transmissionEnvelopeSchema = z.object({
  result: z.string(),
  arguments: z.unknown().optional(),
})

const torrentFileSchema = z.object({
  name: z.string(),
  length: z.number().nonnegative(),
  bytesCompleted: z.number().nonnegative(),
})

// The daemon only returns the fields requested by the caller.
const torrentSchema = z.object({
  id: z.int(),
  status: z.int(),
  name: z.string(),
  hashString: z.string(),
  downloadDir: z.string(),
  percentDone: z.number(),
  leftUntilDone: z.number(),
  totalSize: z.number(),
  eta: z.number(),
  rateDownload: z.number(),
  peersConnected: z.number(),
  peersSendingToUs: z.number(),
  isStalled: z.boolean(),
  error: z.number(),
  errorString: z.string(),
  addedDate: z.number(),
  activityDate: z.number(),
  doneDate: z.number(),
  secondsSeeding: z.number(),
  uploadRatio: z.number(),
  uploadedEver: z.number(),
  rateUpload: z.number(),
  files: z.array(torrentFileSchema),
  fileStats: z.array(z.object({ wanted: z.boolean().optional() })),
}).partial()

const addedTorrentSchema = z.object({
  id: z.int(),
  name: z.string().optional(),
  hashString: z.string().optional(),
})

export const transmissionResultSchemas = {
  'session-get': z.object({
    version: z.string().optional(),
    'incomplete-dir-enabled': z.boolean().optional(),
    'incomplete-dir': z.string().optional(),
  }),
  'session-stats': z.object({
    'cumulative-stats': z.object({
      uploadedBytes: z.int().nonnegative(),
      downloadedBytes: z.int().nonnegative(),
    }),
  }),
  'torrent-get': z.object({ torrents: z.array(torrentSchema) }),
  'torrent-add': z.object({
    'torrent-added': addedTorrentSchema.optional(),
    'torrent-duplicate': addedTorrentSchema.optional(),
  }),
  'torrent-start': z.object({}),
  'torrent-stop': z.object({}),
  'torrent-remove': z.object({}),
}

export type TransmissionTorrent = z.infer<typeof torrentSchema>
export type TransmissionMethod = keyof typeof transmissionResultSchemas
export type TransmissionResult<Method extends TransmissionMethod> = z.output<(typeof transmissionResultSchemas)[Method]>
