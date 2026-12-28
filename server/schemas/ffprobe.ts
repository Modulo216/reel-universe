import { z } from 'zod'

const text = z.string().nullish()
const numericMetadata = z.union([z.number(), z.string()]).nullish()
const dispositionFlag = z.union([z.number(), z.string(), z.boolean()]).nullish()

const streamSchema = z.object({
  codec_type: text,
  codec_name: text,
  profile: text,
  width: numericMetadata,
  height: numericMetadata,
  pix_fmt: text,
  color_transfer: text,
  channels: numericMetadata,
  channel_layout: text,
  disposition: z.object({
    default: dispositionFlag,
    attached_pic: dispositionFlag,
  }).nullish(),
  tags: z.object({ title: text }).nullish(),
  side_data_list: z.array(z.looseObject({ side_data_type: text })).nullish(),
})

export const ffprobeSchema = z.object({
  streams: z.array(streamSchema).nullish(),
  format: z.object({ duration: numericMetadata }).nullish(),
})

export type ProbeStream = z.infer<typeof streamSchema>
