import { z } from 'zod'

const optionalSetting = z.string().optional()

export const configEnvSchema = z.object({
  HOST: optionalSetting,
  PORT: optionalSetting
    .transform((value) => value ? Number(value) : undefined)
    .pipe(z.int().min(1).max(65_535).optional()),
  REEL_PUBLIC_HOST: optionalSetting,
  REEL_PUBLIC_URL: optionalSetting,
  REEL_DEPLOY_HOST: optionalSetting,
  REEL_STORAGE_ROOT: optionalSetting,
  REEL_STORAGE_UUID: optionalSetting,
  REEL_MOVIE_DIR: optionalSetting,
  REEL_DOWNLOAD_DIR: optionalSetting,
  TRANSMISSION_RPC_URL: optionalSetting,
  PLEX_BASE_URL: optionalSetting,
  PLEX_PLAYBACK_URL: optionalSetting,
  FFPROBE_BINARY: optionalSetting,
  FEED_CONFIG_PATH: optionalSetting,
  PLEX_TOKEN_FILE: optionalSetting,
  TMDB_TOKEN_FILE: optionalSetting,
  LG_SSAP_CERT_FILE: optionalSetting,
  REEL_CLEAR_SEED_DAYS: optionalSetting,
  REEL_CLEAR_RATIO: optionalSetting,
})

export const httpEndpointSchema = z.string()
  .transform((value) => URL.parse(value))
  .pipe(z.instanceof(URL))
  .refine((url) => ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash)

export const httpOriginSchema = httpEndpointSchema.refine((url) => url.pathname === '/' && !url.search)

export const clearanceThresholdSchema = z.coerce.number().nonnegative()
