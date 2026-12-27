import { z } from 'zod'

export const MAX_PLAYBACK_DEVICE_ID_LENGTH = 32
export const playbackDeviceIdSchema = z.string().regex(new RegExp(`^[a-z0-9][a-z0-9-]{0,${MAX_PLAYBACK_DEVICE_ID_LENGTH - 1}}$`))
export const plexClientIdSchema = z.string().regex(/^[a-z0-9-]{1,128}$/i)
const macAddressSchema = z.string().regex(/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i)

// Keep legacy fields when setup saves an existing registration.
const playbackDeviceSchema = z.looseObject({
  id: playbackDeviceIdSchema,
  mac: macAddressSchema,
  plexClientId: plexClientIdSchema,
})

export const playbackDevicesSchema = z.array(playbackDeviceSchema).refine((devices) => (
  (['id', 'mac', 'plexClientId'] as const).every((key) => (
    new Set(devices.map((device) => device[key].toLowerCase())).size === devices.length
  ))
))

const neighborSchema = z.object({
  dst: z.ipv4(),
  lladdr: macAddressSchema,
  state: z.array(z.string()).nullish(),
})

export const neighborTableSchema = z.array(neighborSchema.nullable().catch(null))
  .transform((neighbors) => neighbors.filter((neighbor) => neighbor !== null))

export type PlaybackDevice = z.infer<typeof playbackDeviceSchema>
export type Neighbor = z.infer<typeof neighborSchema>
