import { z } from 'zod'

const errorCode = z.union([z.number(), z.string()]).nullish()

export const ssapMessageSchema = z.object({
  id: z.string().nullish(),
  type: z.string().nullish(),
  error: errorCode,
  payload: z.looseObject({
    returnValue: z.boolean().optional(),
    errorText: z.string().nullish(),
    errorCode,
    'client-key': z.string().nullish(),
  }).nullish(),
})

const appSchema = z.object({
  id: z.string().optional(),
  name: z.string().nullish(),
  title: z.string().nullish(),
})

export const ssapAppListSchema = z.array(appSchema.nullable().catch(null))
  .transform((apps) => apps.filter((app) => app !== null))

export const ssapAppStateSchema = z.object({
  running: z.boolean().optional(),
  visible: z.boolean().optional(),
})

export type SsapMessage = z.infer<typeof ssapMessageSchema>
