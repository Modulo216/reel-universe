import { z } from 'zod'

export const findmntResultSchema = z.object({ filesystems: z.array(z.unknown()).nullish() })
  .transform(({ filesystems }) => filesystems?.[0])
  .pipe(z.object({ uuid: z.string().nullish(), source: z.string().nullish() }).nullish())
